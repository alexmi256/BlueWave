#include "bw_test.h"
#include "synth.h"

int main(void)
{
    BW_TEST_ASSERT_STR_EQ("synth", bw_synth_scaffold_id());
    BW_TEST_PASS("synth scaffold placeholder");
    return 0;
}
