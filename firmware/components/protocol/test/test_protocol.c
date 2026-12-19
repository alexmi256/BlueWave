#include "bw_test.h"
#include "protocol.h"

int main(void)
{
    BW_TEST_ASSERT_STR_EQ("protocol", bw_protocol_scaffold_id());
    BW_TEST_PASS("protocol scaffold placeholder");
    return 0;
}
