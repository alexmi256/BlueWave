"use strict";

/**
 * Zigbee2MQTT external converter for the BlueWave ESP32-H2 Zigbee firmware.
 *
 * Contract: docs/zigbee-cluster.md (cluster 0xFC00, manufacturer code 0x1132,
 * Basic identity BlueWave / "BlueWave Zigbee", endpoint 1).
 * Install/entity/automation guide: docs/07-zigbee-home-assistant.md.
 *
 * Deliberately self-contained: it only requires the zigbee-herdsman-converters
 * package shipped with Zigbee2MQTT (2.14.4-1 ships zigbee-herdsman-converters
 * 26.139.0). 0xFC00 is registered on the device through device.addCustomCluster
 * from onEvent/configure, the same call used by modernExtend.deviceAddCustomCluster;
 * the helper itself is not exported by the package root, so this avoids a
 * second require while keeping the modern registration semantics.
 */

const {access: ea, Binary, Enum, Numeric} = require("zigbee-herdsman-converters");

const CLUSTER_NAME = "bluewaveCluster";
const CLUSTER_ID = 0xfc00;
const MANUFACTURER_CODE = 0x1132;

// ZCL data types from Zcl.DataType (numeric to avoid requiring zigbee-herdsman).
const ZCL_TYPE = Object.freeze({
    BOOL: 0x10,
    UINT8: 0x20,
    UINT16: 0x21,
});

const WAVEFORMS = Object.freeze(["off", "sine", "triangle", "pulse"]);
const PATTERN_NAMES = Object.freeze([
    // Z2M/HA label for raw 0. Not "none": HA's MQTT select treats a "None"
    // payload as its reset-to-unknown sentinel. Wire value 0 is unchanged.
    "off",
    "pulse_buzz",
    "two_tone_beat",
    "ping_tap",
    "chug",
    "slow_throb",
    "swell",
    "heartbeat",
    "rumble",
    "stutter",
    "random_sequence",
]);
const MODE_NAMES = Object.freeze(["idle", "live", "sequence", "stopped"]);

function lookupFromNames(names) {
    const out = Object.create(null);
    for (let i = 0; i < names.length; i++) out[names[i]] = i;
    return Object.freeze(out);
}

const WAVEFORM_IDS = lookupFromNames(WAVEFORMS);
const PATTERN_IDS = lookupFromNames(PATTERN_NAMES);

function buildMask(bits) {
    const valueToLabel = {};
    const labelToValue = {};
    const labels = [];
    const maxMask = (1 << bits.length) - 1;
    for (let mask = 1; mask <= maxMask; mask++) {
        const label = bits.filter((_, index) => (mask & (1 << index)) !== 0).join("+");
        valueToLabel[mask] = label;
        labelToValue[label] = mask;
        labels.push(label);
    }
    return Object.freeze({
        bits: Object.freeze(bits.slice()),
        maxMask,
        labels: Object.freeze(labels),
        valueToLabel: Object.freeze(valueToLabel),
        labelToValue: Object.freeze(labelToValue),
    });
}

const KIND_MASK = buildMask(["gate", "ping", "swell", "beat"]);
const WAVEFORM_MASK = buildMask(["sine", "triangle", "pulse"]);
const ENVELOPE_MASK = buildMask(["sine", "triangle", "ramp"]);

function finiteNumber(value, key) {
    let number = value;
    if (typeof value === "string" && value.trim() !== "") number = Number(value);
    if (typeof number !== "number" || !Number.isFinite(number)) {
        throw new Error(`${key}: expected a finite number, got ${JSON.stringify(value)}`);
    }
    return number;
}

function integerInRange(value, key, min, max) {
    const number = finiteNumber(value, key);
    if (number < min || number > max) {
        throw new Error(`${key}: ${number} is outside ${min}..${max}`);
    }
    return Math.round(number);
}

function gridInRange(value, key, min, max, grid) {
    const number = finiteNumber(value, key);
    if (number < min || number > max) {
        throw new Error(`${key}: ${number} is outside ${min}..${max}`);
    }
    return Math.round(number / grid) * grid;
}

function scaledInRange(value, key, min, max, factor, rawMin, rawMax) {
    const number = finiteNumber(value, key);
    if (number < min || number > max) {
        throw new Error(`${key}: ${number} is outside ${min}..${max}`);
    }
    const raw = Math.round(number * factor);
    if (raw < rawMin || raw > rawMax) {
        throw new Error(`${key}: ${number} rounds outside firmware raw range ${rawMin}..${rawMax}`);
    }
    return raw;
}

function booleanValue(value, key) {
    if (typeof value === "boolean") return value;
    if (value === 1 || value === 0) return value === 1;
    if (typeof value === "string") {
        const upper = value.trim().toUpperCase();
        if (upper === "ON" || upper === "TRUE" || upper === "1") return true;
        if (upper === "OFF" || upper === "FALSE" || upper === "0") return false;
    }
    throw new Error(`${key}: expected true/false (ON/OFF), got ${JSON.stringify(value)}`);
}

function booleanFromRaw(raw) {
    return raw === true || raw === 1 || raw === "1" || raw === "true" || raw === "ON";
}

function enumToRaw(names, ids, value, key) {
    if (typeof value === "string") {
        if (Object.prototype.hasOwnProperty.call(ids, value)) return ids[value];
        throw new Error(`${key}: expected one of ${names.join(", ")}, got ${JSON.stringify(value)}`);
    }
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < names.length) {
        return value;
    }
    throw new Error(`${key}: expected one of ${names.join(", ")} or 0..${names.length - 1}`);
}

function enumFromRaw(names, raw) {
    const index = Number(raw);
    return Number.isInteger(index) && index >= 0 && index < names.length ? names[index] : String(raw);
}

function maskToRaw(mask, value, key) {
    if (typeof value === "string") {
        if (Object.prototype.hasOwnProperty.call(mask.labelToValue, value)) return mask.labelToValue[value];
        throw new Error(`${key}: expected a mask label (${mask.labels.join(", ")}), got ${JSON.stringify(value)}`);
    }
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= mask.maxMask) {
        return value;
    }
    throw new Error(`${key}: expected a mask label or raw bitmask 1..${mask.maxMask}`);
}

function maskFromRaw(mask, raw) {
    const value = Number(raw);
    return mask.valueToLabel[value] ?? String(raw);
}

function numberFromRaw(raw) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
}

function scaledFromRaw(raw, factor) {
    const value = Number(raw);
    return Number.isFinite(value) ? value * factor : undefined;
}

/**
 * One descriptor per 0xFC00 attribute. The cluster definition, read/write
 * mapping and exposes below are all derived from this table so the wire
 * contract stays in one place.
 */
const DESCRIPTORS = [];

function descriptor(spec) {
    DESCRIPTORS.push(spec);
    return spec;
}

// Status and pattern selection (0x0000..0x0003).
descriptor({
    property: "active_mask",
    attr: "active_mask",
    attrId: 0x0000,
    type: ZCL_TYPE.UINT8,
    zclMin: 0,
    zclMax: 7,
    writable: false,
    readable: true,
    reportable: true,
    fromRaw: numberFromRaw,
});
descriptor({
    property: "mode",
    attr: "mode",
    attrId: 0x0001,
    type: ZCL_TYPE.UINT8,
    zclMin: 0,
    zclMax: 3,
    writable: false,
    readable: true,
    reportable: true,
    fromRaw: (raw) => enumFromRaw(MODE_NAMES, raw),
});
descriptor({
    property: "pattern_id",
    attr: "pattern_id",
    attrId: 0x0002,
    type: ZCL_TYPE.UINT8,
    zclMin: 0,
    zclMax: 10,
    writable: true,
    readable: true,
    reportable: true,
    fromRaw: (raw) => enumFromRaw(PATTERN_NAMES, raw),
    toRaw: (value, key) => enumToRaw(PATTERN_NAMES, PATTERN_IDS, value, key),
});
descriptor({
    property: "pattern_active",
    attr: "pattern_active",
    attrId: 0x0003,
    type: ZCL_TYPE.BOOL,
    writable: false,
    readable: true,
    reportable: true,
    fromRaw: booleanFromRaw,
});

// Global controls (0x0010..0x0013).
descriptor({
    property: "master_amplitude",
    attr: "master_amplitude",
    attrId: 0x0010,
    type: ZCL_TYPE.UINT8,
    zclMin: 0,
    zclMax: 100,
    writable: true,
    readable: true,
    reportable: true,
    fromRaw: numberFromRaw,
    toRaw: (value, key) => integerInRange(value, key, 0, 100),
});
descriptor({
    property: "mute",
    attr: "mute",
    attrId: 0x0011,
    type: ZCL_TYPE.BOOL,
    writable: true,
    readable: true,
    reportable: true,
    fromRaw: booleanFromRaw,
    toRaw: (value, key) => booleanValue(value, key),
});
descriptor({
    property: "live_run",
    attr: "live_run",
    attrId: 0x0012,
    type: ZCL_TYPE.BOOL,
    writable: true,
    readable: true,
    reportable: true,
    fromRaw: booleanFromRaw,
    toRaw: (value, key) => booleanValue(value, key),
});
descriptor({
    property: "all_stop",
    attr: "all_stop",
    attrId: 0x0013,
    type: ZCL_TYPE.BOOL,
    writable: true,
    readable: false,
    reportable: false,
    toRaw: (value, key) => {
        if (value === true || value === 1) return true;
        if (typeof value === "string" && ["STOP", "ON", "TRUE", "1"].includes(value.trim().toUpperCase())) {
            return true;
        }
        throw new Error(`${key}: all_stop is a write-only stop pulse; send "STOP"`);
    },
});

// Motor blocks 1..3 at 0x0020 / 0x0030 / 0x0040.
for (const motor of [1, 2, 3]) {
    const base = 0x0020 + (motor - 1) * 0x10;
    const prefix = `motor${motor}`;
    descriptor({
        property: `waveform_${motor}`,
        attr: `${prefix}_waveform`,
        attrId: base + 0x00,
        type: ZCL_TYPE.UINT8,
        zclMin: 0,
        zclMax: 3,
        writable: true,
        readable: true,
        reportable: true,
        fromRaw: (raw) => enumFromRaw(WAVEFORMS, raw),
        toRaw: (value, key) => enumToRaw(WAVEFORMS, WAVEFORM_IDS, value, key),
    });
    descriptor({
        property: `frequency_${motor}`,
        attr: `${prefix}_frequency_hz`,
        attrId: base + 0x01,
        type: ZCL_TYPE.UINT16,
        zclMin: 20,
        zclMax: 1000,
        writable: true,
        readable: true,
        reportable: true,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 20, 1000),
    });
    descriptor({
        property: `amplitude_${motor}`,
        attr: `${prefix}_amplitude_pct`,
        attrId: base + 0x02,
        type: ZCL_TYPE.UINT8,
        zclMin: 0,
        zclMax: 100,
        writable: true,
        readable: true,
        reportable: true,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 0, 100),
    });
    descriptor({
        property: `phase_${motor}`,
        attr: `${prefix}_phase_deg`,
        attrId: base + 0x03,
        type: ZCL_TYPE.UINT16,
        zclMin: 0,
        zclMax: 360,
        writable: true,
        readable: true,
        reportable: true,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 0, 360),
    });
    descriptor({
        property: `ramp_${motor}`,
        attr: `${prefix}_ramp_ms`,
        attrId: base + 0x04,
        type: ZCL_TYPE.UINT16,
        zclMin: 20,
        zclMax: 5000,
        writable: true,
        readable: true,
        reportable: true,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 20, 5000),
    });
}

// Random Sequence bounds 0x0050..0x005E.
const RANDOM_BOUNDS = [
    {
        property: "random_duration_min",
        attr: "random_duration_min_s",
        attrId: 0x0050,
        zclMin: 1,
        zclMax: 30,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 1, 30),
    },
    {
        property: "random_duration_max",
        attr: "random_duration_max_s",
        attrId: 0x0051,
        zclMin: 1,
        zclMax: 30,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => integerInRange(value, key, 1, 30),
    },
    {
        property: "random_frequency_min",
        attr: "random_frequency_min_10hz",
        attrId: 0x0052,
        zclMin: 2,
        zclMax: 25,
        fromRaw: (raw) => scaledFromRaw(raw, 10),
        toRaw: (value, key) => scaledInRange(value, key, 20, 250, 0.1, 2, 25),
    },
    {
        property: "random_frequency_max",
        attr: "random_frequency_max_10hz",
        attrId: 0x0053,
        zclMin: 2,
        zclMax: 25,
        fromRaw: (raw) => scaledFromRaw(raw, 10),
        toRaw: (value, key) => scaledInRange(value, key, 20, 250, 0.1, 2, 25),
    },
    {
        property: "random_rate_min",
        attr: "random_rate_min_half_hz",
        attrId: 0x0054,
        zclMin: 1,
        zclMax: 20,
        fromRaw: (raw) => scaledFromRaw(raw, 0.5),
        toRaw: (value, key) => scaledInRange(value, key, 0.5, 10, 2, 1, 20),
    },
    {
        property: "random_rate_max",
        attr: "random_rate_max_half_hz",
        attrId: 0x0055,
        zclMin: 1,
        zclMax: 20,
        fromRaw: (raw) => scaledFromRaw(raw, 0.5),
        toRaw: (value, key) => scaledInRange(value, key, 0.5, 10, 2, 1, 20),
    },
    {
        property: "random_duty_min",
        attr: "random_duty_min_pct",
        attrId: 0x0056,
        zclMin: 5,
        zclMax: 95,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 5, 95, 5),
    },
    {
        property: "random_duty_max",
        attr: "random_duty_max_pct",
        attrId: 0x0057,
        zclMin: 5,
        zclMax: 95,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 5, 95, 5),
    },
    {
        property: "random_depth_min",
        attr: "random_depth_min_pct",
        attrId: 0x0058,
        zclMin: 0,
        zclMax: 100,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 0, 100, 5),
    },
    {
        property: "random_depth_max",
        attr: "random_depth_max_pct",
        attrId: 0x0059,
        zclMin: 0,
        zclMax: 100,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 0, 100, 5),
    },
    {
        property: "random_amplitude_min",
        attr: "random_amplitude_min_pct",
        attrId: 0x005a,
        zclMin: 0,
        zclMax: 100,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 0, 100, 5),
    },
    {
        property: "random_amplitude_max",
        attr: "random_amplitude_max_pct",
        attrId: 0x005b,
        zclMin: 0,
        zclMax: 100,
        fromRaw: numberFromRaw,
        toRaw: (value, key) => gridInRange(value, key, 0, 100, 5),
    },
    {
        property: "random_kind_mask",
        attr: "random_kind_mask",
        attrId: 0x005c,
        zclMin: 1,
        zclMax: 15,
        fromRaw: (raw) => maskFromRaw(KIND_MASK, raw),
        toRaw: (value, key) => maskToRaw(KIND_MASK, value, key),
    },
    {
        property: "random_waveform_mask",
        attr: "random_waveform_mask",
        attrId: 0x005d,
        zclMin: 1,
        zclMax: 7,
        fromRaw: (raw) => maskFromRaw(WAVEFORM_MASK, raw),
        toRaw: (value, key) => maskToRaw(WAVEFORM_MASK, value, key),
    },
    {
        property: "random_envelope_mask",
        attr: "random_envelope_mask",
        attrId: 0x005e,
        zclMin: 1,
        zclMax: 7,
        fromRaw: (raw) => maskFromRaw(ENVELOPE_MASK, raw),
        toRaw: (value, key) => maskToRaw(ENVELOPE_MASK, value, key),
    },
];
for (const bound of RANDOM_BOUNDS) {
    descriptor({
        ...bound,
        type: ZCL_TYPE.UINT8,
        writable: true,
        readable: true,
        reportable: true,
    });
}

function buildClusterAttribute(desc) {
    const attribute = {
        name: desc.attr,
        ID: desc.attrId,
        type: desc.type,
        manufacturerCode: MANUFACTURER_CODE,
    };
    if (desc.writable) attribute.write = true;
    if (!desc.readable) attribute.read = false;
    if (desc.reportable) attribute.report = true;
    if (desc.zclMin !== undefined) attribute.min = desc.zclMin;
    if (desc.zclMax !== undefined) attribute.max = desc.zclMax;
    return attribute;
}

const clusterAttributes = {};
for (const desc of DESCRIPTORS) {
    clusterAttributes[desc.attr] = buildClusterAttribute(desc);
}

const bluewaveCluster = {
    name: CLUSTER_NAME,
    ID: CLUSTER_ID,
    manufacturerCode: MANUFACTURER_CODE,
    attributes: clusterAttributes,
    commands: {},
    commandsResponse: {},
};

// Exposes (entities exposed through Zigbee2MQTT MQTT discovery).
function numericExpose(name, label, unit, min, max, step, description, category) {
    let expose = new Numeric(name, ea.ALL)
        .withLabel(label)
        .withDescription(description)
        .withValueMin(min)
        .withValueMax(max)
        .withValueStep(step);
    if (unit !== undefined) expose = expose.withUnit(unit);
    if (category !== undefined) expose = expose.withCategory(category);
    return expose;
}

const exposes = [
    new Enum("pattern_id", ea.ALL, [...PATTERN_NAMES])
        .withLabel("Pattern")
        .withDescription(
            "0 off/stop (raw 0 is none/stop on the wire; HA option label is off to avoid HA's None sentinel), 1–9 Quick patterns (pulse_buzz, two_tone_beat, ping_tap, chug, slow_throb, swell, heartbeat, rumble, stutter), 10 Random Sequence. Starting a pattern preempts live output.",
        ),
    new Binary("pattern_active", ea.STATE, true, false)
        .withLabel("Pattern active")
        .withDescription("True while a firmware Quick pattern or Random Sequence is active.")
        .withCategory("diagnostic"),
    numericExpose(
        "master_amplitude",
        "Master amplitude",
        "%",
        0,
        100,
        1,
        "Master amplitude applied live to live output and active patterns (boot default 100 %).",
    ),
    new Binary("mute", ea.ALL, true, false)
        .withLabel("Mute")
        .withDescription("Master mute; glides master gain to 0 and back without changing per-motor targets."),
    new Binary("live_run", ea.ALL, true, false)
        .withLabel("Live run")
        .withDescription(
            "Latched live output switch. On stops any active pattern, enables stored live targets and arms the 30 s watchdog; off ramps to silence and latches STOPPED.",
        ),
    new Enum("all_stop", ea.SET, ["STOP"])
        .withLabel("All stop")
        .withDescription(
            "Momentary stop (Home Assistant button). Ramps all motors and any active pattern to silence, clears pattern_id, clears live_run and latches STOPPED. Write-only; no state/report.",
        ),
];

for (const motor of [1, 2, 3]) {
    exposes.push(
        new Enum(`waveform_${motor}`, ea.ALL, [...WAVEFORMS])
            .withLabel(`Motor ${motor} waveform`)
            .withDescription(`Motor ${motor} waveform (off = silence; pulse is a 50 % square).`),
        numericExpose(
            `frequency_${motor}`,
            `Motor ${motor} frequency`,
            "Hz",
            20,
            250,
            5,
            `Motor ${motor} frequency (UI tactile band 20–250 Hz; firmware accepts 20–1000 Hz).`,
        ),
        numericExpose(
            `amplitude_${motor}`,
            `Motor ${motor} amplitude`,
            "%",
            0,
            100,
            5,
            `Motor ${motor} stored target amplitude (0–100 %; H5 ceiling and continuous-drive limiter still apply in firmware).`,
        ),
        numericExpose(
            `phase_${motor}`,
            `Motor ${motor} phase`,
            "°",
            0,
            360,
            5,
            `Motor ${motor} phase offset (360° is accepted and normalised to 0° by firmware).`,
        ),
        numericExpose(
            `ramp_${motor}`,
            `Motor ${motor} ramp`,
            "ms",
            20,
            5000,
            5,
            `Motor ${motor} soft ramp/glide time (20–5000 ms).`,
        ),
    );
}

exposes.push(
    numericExpose(
        "random_duration_min",
        "Random duration min",
        "s",
        1,
        30,
        1,
        "Minimum Random Sequence segment duration (seconds).",
        "config",
    ),
    numericExpose(
        "random_duration_max",
        "Random duration max",
        "s",
        1,
        30,
        1,
        "Maximum Random Sequence segment duration (seconds); must be >= min.",
        "config",
    ),
    numericExpose(
        "random_frequency_min",
        "Random frequency min",
        "Hz",
        20,
        250,
        10,
        "Minimum Random Sequence carrier frequency (Hz, 10 Hz grid); with beat enabled max must be at least one 10 Hz step higher.",
        "config",
    ),
    numericExpose(
        "random_frequency_max",
        "Random frequency max",
        "Hz",
        20,
        250,
        10,
        "Maximum Random Sequence carrier frequency (Hz, 10 Hz grid).",
        "config",
    ),
    numericExpose(
        "random_rate_min",
        "Random rate min",
        "Hz",
        0.5,
        10,
        0.5,
        "Minimum Random Sequence envelope rate (Hz, 0.5 Hz grid).",
        "config",
    ),
    numericExpose(
        "random_rate_max",
        "Random rate max",
        "Hz",
        0.5,
        10,
        0.5,
        "Maximum Random Sequence envelope rate (Hz, 0.5 Hz grid); with gate enabled must be >= 1 Hz.",
        "config",
    ),
    numericExpose(
        "random_duty_min",
        "Random duty min",
        "%",
        5,
        95,
        5,
        "Minimum GATE duty (5–95 %, 5 % grid).",
        "config",
    ),
    numericExpose(
        "random_duty_max",
        "Random duty max",
        "%",
        5,
        95,
        5,
        "Maximum GATE duty (5–95 %, 5 % grid); must be >= min.",
        "config",
    ),
    numericExpose(
        "random_depth_min",
        "Random depth min",
        "%",
        0,
        100,
        5,
        "Minimum SWELL depth (0–100 %, 5 % grid).",
        "config",
    ),
    numericExpose(
        "random_depth_max",
        "Random depth max",
        "%",
        0,
        100,
        5,
        "Maximum SWELL depth (0–100 %, 5 % grid); must be >= min.",
        "config",
    ),
    numericExpose(
        "random_amplitude_min",
        "Random amplitude min",
        "%",
        0,
        100,
        5,
        "Minimum generated segment amplitude (0–100 %, 5 % grid).",
        "config",
    ),
    numericExpose(
        "random_amplitude_max",
        "Random amplitude max",
        "%",
        0,
        100,
        5,
        "Maximum generated segment amplitude (0–100 %, 5 % grid); must be >= min.",
        "config",
    ),
    new Enum("random_kind_mask", ea.ALL, [...KIND_MASK.labels])
        .withLabel("Random kinds")
        .withDescription(
            "Enabled Random Sequence firmware kinds as a bit mask (raw 1–15, nonzero; gate=1, ping=2, swell=4, beat=8). Label lists the enabled bits.",
        )
        .withCategory("config"),
    new Enum("random_waveform_mask", ea.ALL, [...WAVEFORM_MASK.labels])
        .withLabel("Random waveforms")
        .withDescription(
            "Enabled Random Sequence waveforms as a bit mask (raw 1–7, nonzero; sine=1, triangle=2, pulse=4). Label lists the enabled bits.",
        )
        .withCategory("config"),
    new Enum("random_envelope_mask", ea.ALL, [...ENVELOPE_MASK.labels])
        .withLabel("Random envelopes")
        .withDescription(
            "Enabled Random Sequence SWELL envelopes as a bit mask (raw 1–7, nonzero; sine=1, triangle=2, ramp=4). Label lists the enabled bits.",
        )
        .withCategory("config"),
    new Numeric("active_mask", ea.STATE)
        .withLabel("Fitted motor mask")
        .withDescription("Read-only fitted motor mask reported by the I2S profile: 0x01 std_bringup (motor 1) or 0x07 tdm8_16 (motors 1–3).")
        .withValueMin(0)
        .withValueMax(7)
        .withCategory("diagnostic"),
    new Enum("mode", ea.STATE, [...MODE_NAMES])
        .withLabel("Mode")
        .withDescription("Read-only device mode: idle, live (live output or firmware pattern), sequence (reserved), stopped.")
        .withCategory("diagnostic"),
);

// fromZigbee: map all reported/read 0xFC00 attributes; sparse reports only publish present keys.
const bluewaveFromZigbee = {
    cluster: CLUSTER_NAME,
    type: ["attributeReport", "readResponse"],
    convert: (model, msg) => {
        const data = (msg && msg.data) || {};
        const payload = {};
        for (const desc of DESCRIPTORS) {
            if (!desc.readable) continue;
            let raw;
            if (Object.prototype.hasOwnProperty.call(data, desc.attr)) raw = data[desc.attr];
            else if (Object.prototype.hasOwnProperty.call(data, desc.attrId)) raw = data[desc.attrId];
            else if (Object.prototype.hasOwnProperty.call(data, String(desc.attrId))) raw = data[String(desc.attrId)];
            else continue;
            if (raw === undefined) continue;
            let value;
            try {
                value = desc.fromRaw(raw);
            } catch {
                value = undefined;
            }
            if (value !== undefined) payload[desc.property] = value;
        }
        return Object.keys(payload).length > 0 ? payload : undefined;
    },
};

// toZigbee: one converter per state property; writes never return optimistic state.
const toZigbee = DESCRIPTORS.map((desc) => {
    const converter = {key: [desc.property]};
    if (desc.writable) {
        converter.convertSet = async (entity, key, value) => {
            const raw = desc.toRaw(value, key ?? desc.property);
            await entity.write(CLUSTER_NAME, {[desc.attr]: raw}, {manufacturerCode: MANUFACTURER_CODE});
            // No {state}: state changes only when the device reports/responds.
            // Best-effort read-back updates HA from the device's accepted/normalised
            // value even if an unsolicited report is dropped; write errors still propagate.
            if (desc.readable) {
                try {
                    await entity.read(CLUSTER_NAME, [desc.attr], {manufacturerCode: MANUFACTURER_CODE});
                } catch {
                    // The write was confirmed; a failed read-back leaves prior state intact.
                }
            }
        };
    }
    if (desc.readable) {
        converter.convertGet = async (entity) => {
            await entity.read(CLUSTER_NAME, [desc.attr], {manufacturerCode: MANUFACTURER_CODE});
        };
    }
    return converter;
});

function registerCustomCluster(device) {
    if (device && typeof device.addCustomCluster === "function") {
        device.addCustomCluster(CLUSTER_NAME, bluewaveCluster);
    }
}

function bluewaveEndpoint(device) {
    if (!device) return undefined;
    if (typeof device.getEndpoint === "function") {
        const endpoint = device.getEndpoint(1);
        if (endpoint) return endpoint;
    }
    if (Array.isArray(device.endpoints)) {
        return device.endpoints.find((endpoint) => endpoint && endpoint.ID === 1);
    }
    return undefined;
}

async function configureBlueWave(device, coordinatorEndpoint) {
    const endpoint = bluewaveEndpoint(device);
    if (!endpoint) return;

    if (typeof endpoint.bind === "function") {
        await endpoint.bind(CLUSTER_NAME, coordinatorEndpoint);
    }

    const readableAttrs = DESCRIPTORS.filter((desc) => desc.readable).map((desc) => desc.attr);
    for (let i = 0; i < readableAttrs.length; i += 8) {
        try {
            await endpoint.read(CLUSTER_NAME, readableAttrs.slice(i, i + 8), {manufacturerCode: MANUFACTURER_CODE});
        } catch {
            // Best-effort: keep reading/configure-reporting the remaining chunks.
        }
    }

    const reportableAttrs = DESCRIPTORS.filter((desc) => desc.reportable).map((desc) => desc.attr);
    for (let i = 0; i < reportableAttrs.length; i += 4) {
        const items = reportableAttrs.slice(i, i + 4).map((attribute) => ({
            attribute,
            minimumReportInterval: 0,
            maximumReportInterval: 3600,
            reportableChange: 1,
        }));
        try {
            await endpoint.configureReporting(CLUSTER_NAME, items, {manufacturerCode: MANUFACTURER_CODE});
        } catch {
            // Best-effort: reports may be dropped; writes still use read-back.
        }
    }
}

// ModernExtend with the same onEvent/configure hook shape as
// modernExtend.deviceAddCustomCluster, built locally so the converter still
// requires only the zigbee-herdsman-converters package root.
const bluewaveExtend = {
    onEvent: [
        (event) => {
            if (event && event.type === "start" && event.data && event.data.device) {
                registerCustomCluster(event.data.device);
            }
        },
    ],
    configure: [
        (device) => {
            registerCustomCluster(device);
        },
        configureBlueWave,
    ],
    isModernExtend: true,
};

const definition = {
    zigbeeModel: ["BlueWave Zigbee"],
    fingerprint: [{manufacturerName: "BlueWave", modelID: "BlueWave Zigbee"}],
    model: "BlueWave Zigbee",
    vendor: "BlueWave",
    description: "BlueWave three-motor voice-coil haptic plate (ESP32-H2 Zigbee Router)",
    version: "0.0.1",
    ota: false,
    // Legacy field still named in the issue/older external-converter docs; Z2M 2.14 reads `ota`.
    supportsOta: false,
    endpoint: () => ({default: 1}),
    fromZigbee: [bluewaveFromZigbee],
    toZigbee,
    exposes,
    extend: [bluewaveExtend],
};

module.exports = definition;
