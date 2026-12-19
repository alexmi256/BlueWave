#include "bw_test.h"
#include "presets.h"

int main(void)
{
    BW_TEST_ASSERT_STR_EQ("presets", bw_presets_scaffold_id());
    BW_TEST_PASS("presets scaffold placeholder");
    return 0;
}
