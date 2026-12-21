import assert from "node:assert/strict";
import fs from "node:fs";
import Module, {createRequire} from "node:module";
import path from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CONVERTER_PATH = path.join(REPO_ROOT, "integrations/zigbee2mqtt/bluewave.js");

const CLUSTER_NAME = "bluewaveCluster";
const CLUSTER_ID = 0xfc00;
const MFG_CODE = 0x1132;

// Stub of the root exports of zigbee-herdsman-converters 26.139.0 used by the
// converter, so the test needs no npm install or Z2M runtime.
class ExposeStub {
    constructor(type, name, access) {
        this.type = type;
        this.name = name;
        this.property = name;
        this.label = name;
        this.access = access;
    }
    withLabel(label) {
        this.label = label;
        return this;
    }
    withDescription(description) {
        this.description = description;
        return this;
    }
    withCategory(category) {
        this.category = category;
        return this;
    }
    withHomeAssistant(homeassistant) {
        this.homeassistant = homeassistant;
        return this;
    }
    withUnit(unit) {
        this.unit = unit;
        return this;
    }
    withValueMin(value) {
        this.value_min = value;
        return this;
    }
    withValueMax(value) {
        this.value_max = value;
        return this;
    }
    withValueStep(value) {
        this.value_step = value;
        return this;
    }
    withProperty(property) {
        this.property = property;
        return this;
    }
    withEndpoint(endpoint) {
        this.endpoint = endpoint;
        return this;
    }
}

class BinaryStub extends ExposeStub {
    constructor(name, access, valueOn, valueOff) {
        super("binary", name, access);
        this.value_on = valueOn;
        this.value_off = valueOff;
    }
}

class EnumStub extends ExposeStub {
    constructor(name, access, values) {
        super("enum", name, access);
        this.values = [...values];
    }
}

class NumericStub extends ExposeStub {
    constructor(name, access) {
        super("numeric", name, access);
    }
}

const zhcStub = {
    access: Object.freeze({
        STATE: 0b001,
        SET: 0b010,
        GET: 0b100,
        STATE_SET: 0b011,
        STATE_GET: 0b101,
        ALL: 0b111,
    }),
    Binary: BinaryStub,
    Enum: EnumStub,
    Numeric: NumericStub,
};

const require = createRequire(import.meta.url);

function loadConverter() {
    const code = fs.readFileSync(CONVERTER_PATH, "utf8");
    assert.ok(code.length > 0);
    const requires = [];
    const originalLoad = Module._load;
    Module._load = function (request) {
        if (request === CONVERTER_PATH) return originalLoad.apply(this, arguments);
        requires.push(request);
        if (request === "zigbee-herdsman-converters") return zhcStub;
        throw new Error(`unexpected require(${JSON.stringify(request)})`);
    };
    try {
        delete require.cache[require.resolve(CONVERTER_PATH)];
        const definition = require(CONVERTER_PATH);
        return {definition, requires, code};
    } finally {
        Module._load = originalLoad;
    }
}

const {definition, requires, code} = loadConverter();

function makeEndpoint() {
    const calls = {write: [], read: [], bind: [], configureReporting: []};
    return {
        calls,
        async write(cluster, payload, options) {
            calls.write.push({cluster, payload, options});
        },
        async read(cluster, attrs, options) {
            calls.read.push({cluster, attrs, options});
            return {};
        },
        async bind(cluster, target) {
            calls.bind.push({cluster, target});
        },
        async configureReporting(cluster, items, options) {
            calls.configureReporting.push({cluster, items, options});
        },
    };
}

function tzFor(property) {
    const converter = definition.toZigbee.find((entry) => Array.isArray(entry.key) && entry.key.includes(property));
    assert.ok(converter, `missing toZigbee converter for ${property}`);
    return converter;
}

async function setProperty(property, value, endpoint = makeEndpoint()) {
    const converter = tzFor(property);
    assert.equal(typeof converter.convertSet, "function", `${property} should be writable`);
    const result = await converter.convertSet(endpoint, property, value, {});
    return {endpoint, result};
}

function getFzConverter() {
    const converter = definition.fromZigbee.find((entry) => entry.cluster === CLUSTER_NAME);
    assert.ok(converter, `missing fromZigbee converter for ${CLUSTER_NAME}`);
    return converter;
}

function convertReport(data) {
    const converter = getFzConverter();
    return converter.convert(definition, {cluster: CLUSTER_NAME, type: "attributeReport", data}, () => {}, {}, {});
}

const EXPECTED_ATTRS = [
    {attr: "active_mask", property: "active_mask", id: 0x0000, type: 0x20, writable: false, readable: true},
    {attr: "mode", property: "mode", id: 0x0001, type: 0x20, writable: false, readable: true},
    {attr: "pattern_id", property: "pattern_id", id: 0x0002, type: 0x20, writable: true, readable: true},
    {attr: "pattern_active", property: "pattern_active", id: 0x0003, type: 0x10, writable: false, readable: true},
    {attr: "master_amplitude", property: "master_amplitude", id: 0x0010, type: 0x20, writable: true, readable: true},
    {attr: "mute", property: "mute", id: 0x0011, type: 0x10, writable: true, readable: true},
    {attr: "live_run", property: "live_run", id: 0x0012, type: 0x10, writable: true, readable: true},
    {attr: "all_stop", property: "all_stop", id: 0x0013, type: 0x10, writable: true, readable: false},
];

for (const motor of [1, 2, 3]) {
    const base = 0x0020 + (motor - 1) * 0x10;
    EXPECTED_ATTRS.push(
        {
            attr: `motor${motor}_waveform`,
            property: `waveform_${motor}`,
            id: base + 0x00,
            type: 0x20,
            writable: true,
            readable: true,
        },
        {
            attr: `motor${motor}_frequency_hz`,
            property: `frequency_${motor}`,
            id: base + 0x01,
            type: 0x21,
            writable: true,
            readable: true,
        },
        {
            attr: `motor${motor}_amplitude_pct`,
            property: `amplitude_${motor}`,
            id: base + 0x02,
            type: 0x20,
            writable: true,
            readable: true,
        },
        {
            attr: `motor${motor}_phase_deg`,
            property: `phase_${motor}`,
            id: base + 0x03,
            type: 0x21,
            writable: true,
            readable: true,
        },
        {
            attr: `motor${motor}_ramp_ms`,
            property: `ramp_${motor}`,
            id: base + 0x04,
            type: 0x21,
            writable: true,
            readable: true,
        },
    );
}

EXPECTED_ATTRS.push(
    {attr: "random_duration_min_s", property: "random_duration_min", id: 0x0050, type: 0x20, writable: true, readable: true},
    {attr: "random_duration_max_s", property: "random_duration_max", id: 0x0051, type: 0x20, writable: true, readable: true},
    {attr: "random_frequency_min_10hz", property: "random_frequency_min", id: 0x0052, type: 0x20, writable: true, readable: true},
    {attr: "random_frequency_max_10hz", property: "random_frequency_max", id: 0x0053, type: 0x20, writable: true, readable: true},
    {attr: "random_rate_min_half_hz", property: "random_rate_min", id: 0x0054, type: 0x20, writable: true, readable: true},
    {attr: "random_rate_max_half_hz", property: "random_rate_max", id: 0x0055, type: 0x20, writable: true, readable: true},
    {attr: "random_duty_min_pct", property: "random_duty_min", id: 0x0056, type: 0x20, writable: true, readable: true},
    {attr: "random_duty_max_pct", property: "random_duty_max", id: 0x0057, type: 0x20, writable: true, readable: true},
    {attr: "random_depth_min_pct", property: "random_depth_min", id: 0x0058, type: 0x20, writable: true, readable: true},
    {attr: "random_depth_max_pct", property: "random_depth_max", id: 0x0059, type: 0x20, writable: true, readable: true},
    {attr: "random_amplitude_min_pct", property: "random_amplitude_min", id: 0x005a, type: 0x20, writable: true, readable: true},
    {attr: "random_amplitude_max_pct", property: "random_amplitude_max", id: 0x005b, type: 0x20, writable: true, readable: true},
    {attr: "random_kind_mask", property: "random_kind_mask", id: 0x005c, type: 0x20, writable: true, readable: true},
    {attr: "random_waveform_mask", property: "random_waveform_mask", id: 0x005d, type: 0x20, writable: true, readable: true},
    {attr: "random_envelope_mask", property: "random_envelope_mask", id: 0x005e, type: 0x20, writable: true, readable: true},
);

test("converter is self-contained, valid Node syntax and exports one definition", () => {
    assert.deepEqual(requires, ["zigbee-herdsman-converters"]);
    assert.equal(Array.isArray(definition), false);
    assert.equal(typeof definition, "object");
    assert.ok(definition !== null);
});

test("definition identity matches firmware Basic/manufacturer and Z2M expectations", () => {
    assert.equal(definition.model, "BlueWave Zigbee");
    assert.equal(definition.vendor, "BlueWave");
    assert.deepEqual(definition.zigbeeModel, ["BlueWave Zigbee"]);
    assert.deepEqual(definition.fingerprint, [{manufacturerName: "BlueWave", modelID: "BlueWave Zigbee"}]);
    assert.ok(typeof definition.description === "string" && definition.description.length > 0);
    assert.match(definition.version, /^0\.0\.[1-9]\d*$/);
    assert.notEqual(definition.version, "0.0.0");
    assert.equal(definition.ota, false);
    assert.equal(definition.supportsOta, false);
    assert.equal(definition.endpoint().default, 1);
    assert.equal(Array.isArray(definition.fromZigbee), true);
    assert.equal(Array.isArray(definition.toZigbee), true);
    assert.equal(Array.isArray(definition.exposes), true);
    assert.equal(Array.isArray(definition.extend), true);
    assert.equal(definition.extend.length, 1);
    assert.equal(definition.extend[0].isModernExtend, true);
    assert.equal(Array.isArray(definition.extend[0].onEvent), true);
    assert.equal(Array.isArray(definition.extend[0].configure), true);
});

test("onEvent start registers custom cluster 0xFC00 with manufacturer code 0x1132 and exact 38 attributes", () => {
    const added = [];
    const device = {
        addCustomCluster(name, cluster) {
            added.push({name, cluster});
        },
    };
    definition.extend[0].onEvent[0]({type: "start", data: {device}});
    assert.equal(added.length, 1);
    assert.equal(added[0].name, CLUSTER_NAME);
    const cluster = added[0].cluster;
    assert.equal(cluster.name, CLUSTER_NAME);
    assert.equal(cluster.ID, CLUSTER_ID);
    assert.equal(cluster.manufacturerCode, MFG_CODE);
    assert.deepEqual(cluster.commands, {});
    assert.deepEqual(cluster.commandsResponse, {});

    const attributes = Object.values(cluster.attributes);
    assert.equal(attributes.length, 38);
    assert.equal(EXPECTED_ATTRS.length, 38);
    assert.equal(new Set(attributes.map((a) => a.ID)).size, 38, "attribute IDs must be unique");
    assert.equal(new Set(attributes.map((a) => a.name)).size, 38, "attribute names must be unique");

    for (const expected of EXPECTED_ATTRS) {
        const attr = cluster.attributes[expected.attr];
        assert.ok(attr, `missing attribute ${expected.attr}`);
        assert.equal(attr.name, expected.attr);
        assert.equal(attr.ID, expected.id);
        assert.equal(attr.type, expected.type);
        assert.equal(attr.manufacturerCode, MFG_CODE);
        assert.equal(attr.write === true, expected.writable, `${expected.attr} write flag`);
        assert.equal(attr.read === false, !expected.readable, `${expected.attr} read flag`);
        assert.equal(attr.report === true, expected.readable, `${expected.attr} report flag`);
    }
});

test("configure registers cluster, reads all 37 readable attrs and configures reporting with mfgCode", async () => {
    const added = [];
    let endpoint;
    const device = {
        addCustomCluster(name, cluster) {
            added.push({name, cluster});
        },
        getEndpoint(id) {
            return id === 1 ? endpoint : undefined;
        },
    };
    endpoint = makeEndpoint();
    const coordinator = {ID: 1};
    await definition.extend[0].configure[0](device);
    await definition.extend[0].configure[1](device, coordinator);

    assert.equal(added.length, 1);
    assert.equal(added[0].name, CLUSTER_NAME);
    assert.equal(added[0].cluster.ID, CLUSTER_ID);
    assert.deepEqual(endpoint.calls.bind, [{cluster: CLUSTER_NAME, target: coordinator}]);

    const readAttrs = endpoint.calls.read.flatMap((call) => call.attrs);
    const expectedReadable = EXPECTED_ATTRS.filter((a) => a.readable).map((a) => a.attr);
    assert.deepEqual([...readAttrs].sort(), [...expectedReadable].sort());
    assert.equal(endpoint.calls.read.some((call) => call.attrs.includes("all_stop")), false);
    for (const call of endpoint.calls.read) {
        assert.equal(call.cluster, CLUSTER_NAME);
        assert.ok(call.attrs.length <= 8);
        assert.deepEqual(call.options, {manufacturerCode: MFG_CODE});
    }

    const reportingItems = endpoint.calls.configureReporting.flatMap((call) => call.items);
    assert.deepEqual(reportingItems.map((item) => item.attribute).sort(), [...expectedReadable].sort());
    for (const call of endpoint.calls.configureReporting) {
        assert.equal(call.cluster, CLUSTER_NAME);
        assert.ok(call.items.length <= 4);
        assert.deepEqual(call.options, {manufacturerCode: MFG_CODE});
        for (const item of call.items) {
            assert.equal(item.minimumReportInterval, 0);
            assert.equal(item.maximumReportInterval, 3600);
            assert.equal(item.reportableChange, 1);
        }
    }
});

test("configure keeps processing remaining read/reporting chunks when one chunk fails; bind failure propagates", async () => {
    const added = [];
    let endpoint;
    const device = {
        addCustomCluster(name, cluster) {
            added.push({name, cluster});
        },
        getEndpoint(id) {
            return id === 1 ? endpoint : undefined;
        },
    };
    endpoint = makeEndpoint();
    let readCalls = 0;
    let reportingCalls = 0;
    endpoint.read = async (cluster, attrs, options) => {
        readCalls++;
        endpoint.calls.read.push({cluster, attrs, options});
        if (readCalls === 1) throw new Error("read chunk failed");
        return {};
    };
    endpoint.configureReporting = async (cluster, items, options) => {
        reportingCalls++;
        endpoint.calls.configureReporting.push({cluster, items, options});
        if (reportingCalls === 1) throw new Error("report chunk failed");
    };

    await definition.extend[0].configure[1](device, {ID: 1});

    assert.equal(readCalls, 5, "all 37 readable attrs should be read across 5 chunks");
    assert.equal(reportingCalls, 10, "all 37 reportable attrs should be configured across 10 chunks");
    assert.equal(endpoint.calls.read.length, 5);
    assert.equal(endpoint.calls.configureReporting.length, 10);

    const bindFailEndpoint = makeEndpoint();
    bindFailEndpoint.bind = async () => {
        throw new Error("bind failed");
    };
    endpoint = bindFailEndpoint;
    await assert.rejects(() => definition.extend[0].configure[1](device, {ID: 1}), /bind failed/);
});

test("exposes cover all 38 controls/status with expected types, ranges, units and steps", () => {
    const byProperty = new Map(definition.exposes.map((expose) => [expose.property, expose]));
    assert.equal(definition.exposes.length, 38);
    assert.equal(byProperty.size, 38);
    assert.equal(byProperty.has("linkquality"), false, "linkquality is added automatically by Z2M");

    const master = byProperty.get("master_amplitude");
    assert.equal(master.type, "numeric");
    assert.equal(master.access, 0b111);
    assert.equal(master.unit, "%");
    assert.equal(master.value_min, 0);
    assert.equal(master.value_max, 100);
    assert.equal(master.value_step, 1);

    for (const name of ["mute", "live_run"]) {
        const expose = byProperty.get(name);
        assert.equal(expose.type, "binary");
        assert.equal(expose.access, 0b111);
        assert.equal(expose.value_on, true);
        assert.equal(expose.value_off, false);
    }

    const allStop = byProperty.get("all_stop");
    assert.equal(allStop.type, "enum");
    assert.equal(allStop.access, 0b010); // SET only -> Z2M discovers a HA button
    assert.deepEqual(allStop.values, ["STOP"]);

    const pattern = byProperty.get("pattern_id");
    assert.equal(pattern.type, "enum");
    assert.equal(pattern.access, 0b111);
    assert.deepEqual(pattern.values, [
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

    const patternActive = byProperty.get("pattern_active");
    assert.equal(patternActive.type, "binary");
    assert.equal(patternActive.access, 0b001);
    assert.equal(patternActive.category, "diagnostic");

    for (const motor of [1, 2, 3]) {
        const waveform = byProperty.get(`waveform_${motor}`);
        assert.equal(waveform.type, "enum");
        assert.equal(waveform.access, 0b111);
        assert.deepEqual(waveform.values, ["off", "sine", "triangle", "pulse"]);

        const checks = [
            [`frequency_${motor}`, "Hz", 20, 250, 5],
            [`amplitude_${motor}`, "%", 0, 100, 5],
            [`phase_${motor}`, "°", 0, 360, 5],
            [`ramp_${motor}`, "ms", 20, 5000, 5],
        ];
        for (const [name, unit, min, max, step] of checks) {
            const expose = byProperty.get(name);
            assert.equal(expose.type, "numeric");
            assert.equal(expose.access, 0b111);
            assert.equal(expose.unit, unit);
            assert.equal(expose.value_min, min);
            assert.equal(expose.value_max, max);
            assert.equal(expose.value_step, step);
        }
    }

    const randomChecks = [
        ["random_duration_min", "s", 1, 30, 1],
        ["random_duration_max", "s", 1, 30, 1],
        ["random_frequency_min", "Hz", 20, 250, 10],
        ["random_frequency_max", "Hz", 20, 250, 10],
        ["random_rate_min", "Hz", 0.5, 10, 0.5],
        ["random_rate_max", "Hz", 0.5, 10, 0.5],
        ["random_duty_min", "%", 5, 95, 5],
        ["random_duty_max", "%", 5, 95, 5],
        ["random_depth_min", "%", 0, 100, 5],
        ["random_depth_max", "%", 0, 100, 5],
        ["random_amplitude_min", "%", 0, 100, 5],
        ["random_amplitude_max", "%", 0, 100, 5],
    ];
    for (const [name, unit, min, max, step] of randomChecks) {
        const expose = byProperty.get(name);
        assert.equal(expose.type, "numeric", name);
        assert.equal(expose.access, 0b111, name);
        assert.equal(expose.unit, unit, name);
        assert.equal(expose.value_min, min, name);
        assert.equal(expose.value_max, max, name);
        assert.equal(expose.value_step, step, name);
        assert.equal(expose.category, "config", name);
    }

    const kindMask = byProperty.get("random_kind_mask");
    assert.equal(kindMask.type, "enum");
    assert.equal(kindMask.access, 0b111);
    assert.equal(kindMask.values.length, 15);
    for (const label of ["gate", "ping", "swell", "beat", "gate+ping", "gate+ping+swell+beat"]) {
        assert.ok(kindMask.values.includes(label), `kind mask should include ${label}`);
    }
    const waveformMask = byProperty.get("random_waveform_mask");
    assert.equal(waveformMask.values.length, 7);
    for (const label of ["sine", "triangle", "pulse", "sine+triangle+pulse"]) {
        assert.ok(waveformMask.values.includes(label));
    }
    const envelopeMask = byProperty.get("random_envelope_mask");
    assert.equal(envelopeMask.values.length, 7);
    for (const label of ["sine", "triangle", "ramp", "sine+triangle+ramp"]) {
        assert.ok(envelopeMask.values.includes(label));
    }

    const activeMask = byProperty.get("active_mask");
    assert.equal(activeMask.type, "numeric");
    assert.equal(activeMask.access, 0b001);
    assert.equal(activeMask.value_min, 0);
    assert.equal(activeMask.value_max, 7);
    assert.equal(activeMask.category, "diagnostic");

    const mode = byProperty.get("mode");
    assert.equal(mode.type, "enum");
    assert.equal(mode.access, 0b001);
    assert.deepEqual(mode.values, ["idle", "live", "sequence", "stopped"]);
    assert.equal(mode.category, "diagnostic");
});

test("fromZigbee converts a full sparse-safe report and numeric-ID fallback", () => {
    const raw = {
        active_mask: 7,
        mode: 2,
        pattern_id: 10,
        pattern_active: true,
        master_amplitude: 55,
        mute: true,
        live_run: false,
        motor1_waveform: 0,
        motor1_frequency_hz: 20,
        motor1_amplitude_pct: 0,
        motor1_phase_deg: 0,
        motor1_ramp_ms: 20,
        motor2_waveform: 2,
        motor2_frequency_hz: 65,
        motor2_amplitude_pct: 50,
        motor2_phase_deg: 180,
        motor2_ramp_ms: 100,
        motor3_waveform: 3,
        motor3_frequency_hz: 250,
        motor3_amplitude_pct: 100,
        motor3_phase_deg: 360,
        motor3_ramp_ms: 5000,
        random_duration_min_s: 1,
        random_duration_max_s: 30,
        random_frequency_min_10hz: 2,
        random_frequency_max_10hz: 25,
        random_rate_min_half_hz: 1,
        random_rate_max_half_hz: 16,
        random_duty_min_pct: 20,
        random_duty_max_pct: 70,
        random_depth_min_pct: 30,
        random_depth_max_pct: 100,
        random_amplitude_min_pct: 10,
        random_amplitude_max_pct: 50,
        random_kind_mask: 15,
        random_waveform_mask: 7,
        random_envelope_mask: 7,
    };
    const result = convertReport(raw);
    assert.equal(Object.keys(result).length, 37);
    assert.deepEqual(result, {
        active_mask: 7,
        mode: "sequence",
        pattern_id: "random_sequence",
        pattern_active: true,
        master_amplitude: 55,
        mute: true,
        live_run: false,
        waveform_1: "off",
        frequency_1: 20,
        amplitude_1: 0,
        phase_1: 0,
        ramp_1: 20,
        waveform_2: "triangle",
        frequency_2: 65,
        amplitude_2: 50,
        phase_2: 180,
        ramp_2: 100,
        waveform_3: "pulse",
        frequency_3: 250,
        amplitude_3: 100,
        phase_3: 360,
        ramp_3: 5000,
        random_duration_min: 1,
        random_duration_max: 30,
        random_frequency_min: 20,
        random_frequency_max: 250,
        random_rate_min: 0.5,
        random_rate_max: 8,
        random_duty_min: 20,
        random_duty_max: 70,
        random_depth_min: 30,
        random_depth_max: 100,
        random_amplitude_min: 10,
        random_amplitude_max: 50,
        random_kind_mask: "gate+ping+swell+beat",
        random_waveform_mask: "sine+triangle+pulse",
        random_envelope_mask: "sine+triangle+ramp",
    });

    // Sparse reports publish only the present keys; Z2M merges into state.
    assert.deepEqual(convertReport({master_amplitude: 75}), {master_amplitude: 75});
    assert.deepEqual(convertReport({pattern_active: false}), {pattern_active: false});
    assert.deepEqual(convertReport({pattern_id: 0, mode: 0}), {pattern_id: "off", mode: "idle"});
    // Numeric attribute IDs still map when the custom cluster was not applied.
    assert.deepEqual(convertReport({0x0010: 33, 0x0022: 75}), {master_amplitude: 33, amplitude_1: 75});
    assert.equal(convertReport({}), undefined);
    assert.equal(convertReport({not_a_bluewave_attribute: 1}), undefined);
});

test("every readable/writable property maps to the documented cluster attribute for read/get", async () => {
    for (const expected of EXPECTED_ATTRS) {
        const converter = tzFor(expected.property);
        if (expected.readable) {
            assert.equal(typeof converter.convertGet, "function", `${expected.property} convertGet`);
            const endpoint = makeEndpoint();
            await converter.convertGet(endpoint, expected.property, {});
            assert.deepEqual(endpoint.calls.read, [
                {cluster: CLUSTER_NAME, attrs: [expected.attr], options: {manufacturerCode: MFG_CODE}},
            ]);
        } else {
            assert.equal(converter.convertGet, undefined, `${expected.property} must not be readable`);
        }
    }
});

test("writes validate/round to firmware rules, use mfgCode 0x1132 and never return optimistic state", async () => {
    const writableCases = [
        ["master_amplitude", 75, "master_amplitude", 75],
        ["master_amplitude", 49.6, "master_amplitude", 50],
        ["mute", true, "mute", true],
        ["mute", "OFF", "mute", false],
        ["live_run", true, "live_run", true],
        ["live_run", false, "live_run", false],
        ["pattern_id", "heartbeat", "pattern_id", 7],
        ["pattern_id", "random_sequence", "pattern_id", 10],
        ["pattern_id", "off", "pattern_id", 0],
        ["pattern_id", 4, "pattern_id", 4],
        ["waveform_1", "pulse", "motor1_waveform", 3],
        ["waveform_2", "off", "motor2_waveform", 0],
        ["waveform_3", 1, "motor3_waveform", 1],
        ["frequency_1", 64.7, "motor1_frequency_hz", 65],
        ["frequency_2", 250, "motor2_frequency_hz", 250],
        ["frequency_3", 1000, "motor3_frequency_hz", 1000],
        ["amplitude_1", 49.6, "motor1_amplitude_pct", 50],
        ["amplitude_2", 0, "motor2_amplitude_pct", 0],
        ["amplitude_3", 100, "motor3_amplitude_pct", 100],
        ["phase_1", 360, "motor1_phase_deg", 360],
        ["phase_2", 359.6, "motor2_phase_deg", 360],
        ["phase_3", 0, "motor3_phase_deg", 0],
        ["ramp_1", 50, "motor1_ramp_ms", 50],
        ["ramp_2", 20.6, "motor2_ramp_ms", 21],
        ["ramp_3", 5000, "motor3_ramp_ms", 5000],
        ["random_duration_min", 5, "random_duration_min_s", 5],
        ["random_duration_max", 4.6, "random_duration_max_s", 5],
        ["random_frequency_min", 120, "random_frequency_min_10hz", 12],
        ["random_frequency_max", 126, "random_frequency_max_10hz", 13],
        ["random_rate_min", 1.5, "random_rate_min_half_hz", 3],
        ["random_rate_max", 2.3, "random_rate_max_half_hz", 5],
        ["random_duty_min", 33, "random_duty_min_pct", 35],
        ["random_duty_max", 70, "random_duty_max_pct", 70],
        ["random_depth_min", 92, "random_depth_min_pct", 90],
        ["random_depth_max", 100, "random_depth_max_pct", 100],
        ["random_amplitude_min", 10, "random_amplitude_min_pct", 10],
        ["random_amplitude_max", 48, "random_amplitude_max_pct", 50],
        ["random_kind_mask", "gate+swell", "random_kind_mask", 5],
        ["random_kind_mask", 15, "random_kind_mask", 15],
        ["random_waveform_mask", "sine+pulse", "random_waveform_mask", 5],
        ["random_envelope_mask", "triangle+ramp", "random_envelope_mask", 6],
    ];

    for (const [property, value, attr, expectedRaw] of writableCases) {
        const {endpoint, result} = await setProperty(property, value);
        assert.equal(result, undefined, `${property} must not return optimistic state`);
        assert.deepEqual(endpoint.calls.write, [
            {
                cluster: CLUSTER_NAME,
                payload: {[attr]: expectedRaw},
                options: {manufacturerCode: MFG_CODE},
            },
        ]);
        assert.deepEqual(endpoint.calls.read, [
            {
                cluster: CLUSTER_NAME,
                attrs: [attr],
                options: {manufacturerCode: MFG_CODE},
            },
        ]);
        assert.equal(endpoint.calls.read.length, 1);
        assert.equal(result, undefined);
    }

    const {endpoint, result} = await setProperty("all_stop", "STOP");
    assert.equal(result, undefined);
    assert.deepEqual(endpoint.calls.write, [
        {cluster: CLUSTER_NAME, payload: {all_stop: true}, options: {manufacturerCode: MFG_CODE}},
    ]);
    assert.deepEqual(endpoint.calls.read, []);

    // A read-back failure after a confirmed write is ignored (no optimistic state).
    const readFailEndpoint = makeEndpoint();
    readFailEndpoint.read = async () => {
        throw new Error("readback failed");
    };
    const {result: readFailResult} = await setProperty("mute", true, readFailEndpoint);
    assert.equal(readFailResult, undefined);
    assert.equal(readFailEndpoint.calls.write.length, 1);
});

test("invalid writes are rejected locally and read/write errors propagate", async () => {
    const invalidCases = [
        ["master_amplitude", -1],
        ["master_amplitude", 101],
        ["master_amplitude", "not-a-number"],
        ["mute", "maybe"],
        ["pattern_id", "bogus"],
        ["pattern_id", "none"],
        ["pattern_id", 11],
        ["waveform_1", "square"],
        ["waveform_2", 4],
        ["frequency_1", 19],
        ["frequency_1", 1001],
        ["amplitude_1", -1],
        ["amplitude_1", 101],
        ["phase_1", -1],
        ["phase_1", 361],
        ["ramp_1", 19],
        ["ramp_1", 5001],
        ["random_duration_min", 0],
        ["random_duration_max", 31],
        ["random_frequency_min", 10],
        ["random_frequency_max", 260],
        ["random_rate_min", 0.25],
        ["random_rate_max", 10.5],
        ["random_duty_min", 0],
        ["random_duty_max", 100],
        ["random_depth_min", -1],
        ["random_depth_max", 101],
        ["random_amplitude_min", -1],
        ["random_amplitude_max", 101],
        ["random_kind_mask", "gate+unknown"],
        ["random_kind_mask", 0],
        ["random_kind_mask", 16],
        ["random_waveform_mask", 8],
        ["random_envelope_mask", 8],
        ["all_stop", "NOPE"],
        ["all_stop", false],
    ];
    for (const [property, value] of invalidCases) {
        const endpoint = makeEndpoint();
        await assert.rejects(
            () => setProperty(property, value, endpoint),
            Error,
            `${property} should reject ${JSON.stringify(value)}`,
        );
        assert.deepEqual(endpoint.calls.write, [], `${property} must not write invalid value`);
        assert.deepEqual(endpoint.calls.read, [], `${property} must not read invalid value`);
    }

    const failingEndpoint = makeEndpoint();
    failingEndpoint.write = async () => {
        throw new Error("ZCL INVALID_VALUE");
    };
    await assert.rejects(() => setProperty("master_amplitude", 50, failingEndpoint), /ZCL INVALID_VALUE/);

    const failingRead = makeEndpoint();
    failingRead.read = async () => {
        throw new Error("ZCL UNSUPPORTED_ATTRIBUTE");
    };
    await assert.rejects(() => tzFor("mode").convertGet(failingRead, "mode", {}), /UNSUPPORTED_ATTRIBUTE/);
});
