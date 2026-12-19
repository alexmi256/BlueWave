#include "bw_test.h"
#include "sequencer.h"

int main(void)
{
    BW_TEST_ASSERT_STR_EQ("sequencer", bw_sequencer_scaffold_id());
    BW_TEST_PASS("sequencer scaffold placeholder");
    return 0;
}
