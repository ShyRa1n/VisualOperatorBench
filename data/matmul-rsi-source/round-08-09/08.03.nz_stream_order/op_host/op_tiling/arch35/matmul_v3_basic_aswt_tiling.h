/**
 * Copyright (c) 2025 Huawei Technologies Co., Ltd.
 * This program is free software, you can redistribute it and/or modify it under the terms and conditions of
 * CANN Open Software License Agreement Version 2.0 (the "License").
 * Please refer to the License for details. You may not use this file except in compliance with the License.
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
 * See LICENSE in the root of the software repository for the full text of the License.
 */

/* !
 * \file matmul_v3_basic_aswt_tiling.h
 * \brief
 */
#pragma once

#include "matmul_v3_asw_tiling.h"
#include "matmul_v3_common_advanced.h"

namespace optiling {
namespace matmul_v3_advanced {
class MatMulV3BasicAswtTiling : public MatMulV3AswTiling {
public:
    MatMulV3BasicAswtTiling(gert::TilingContext* context, MatMulTilingCfg& cfg) : MatMulV3AswTiling(context, cfg) {};
    ~MatMulV3BasicAswtTiling() override = default;

protected:
    using MatMulV3AswTiling::GetTilingDataProcess;
    ge::graphStatus GetTilingDataProcess(MatMulV3BasicTilingData& data) const override
    {
        const auto status = MatMulV3AswTiling::GetTilingDataProcess(data);
        if (status != ge::GRAPH_SUCCESS || compileInfo_.npuArch != NpuArch::DAV_3510 ||
            batchInfo_ != nullptr || args_.hasBias || isSlice_ || isSplitK_ ||
            fullLoad_ != MatMulV3FullLoad::NONE_FULL_LOAD || model_ != MatMulV3Model::BASIC ||
            l0C2Out_ != MatMulV3L0C2Out::ON_THE_FLY || apiLevel_ != MatMulV3ApiLevel::TENSOR_LEVEL ||
            data.l2CacheDisable != L2CacheMode::L2_CACHE_DEFAULT) {
            return status;
        }

        // A is shared across N tiles. A single unsplit M tile reads each B panel once.
        const bool sharedA = data.nL1 < data.n && data.usedCoreNum > 1;
        const bool singlePassB = data.baseM >= data.m && data.mTailCnt == 1 && data.mBaseTailSplitCnt == 1;
        const uint64_t innerB = args_.isBTrans ? args_.kValue : args_.nValue;
        const uint64_t chunkB = args_.isBTrans ? data.kL1 : data.nL1;
        // Keep the native caching policy when a whole B panel fits the
        // existing full-load budget, including the reduction axis padding.
        const uint64_t alignedK = ops::CeilAlign(args_.kValue, BASIC_BLOCK_SIZE_16);
        const uint64_t panelBytes = alignedK * data.nL1 * args_.bDtypeSize;
        const bool streamingB = panelBytes > compileInfo_.l1Size * 3UL / 4UL;
        if (streamingB && sharedA && singlePassB && innerB * args_.bDtypeSize % ALIGN_128 == 0 &&
            chunkB * args_.bDtypeSize % ALIGN_128 == 0) {
            data.l2CacheDisable = L2CacheMode::B_L2_CACHE_DISABLE;
        }
        return status;
    }

    bool IsCapable() override;
    ge::graphStatus DoOpTiling() override;
    uint64_t GetTilingKey() const override;
    ge::graphStatus GetTilingData(TilingResult& tiling) const override;
    void DoBL1FullLoad();
    void DoAL1FullLoad();
    MatMulV3FullLoad fullLoad_{MatMulV3FullLoad::NONE_FULL_LOAD};
    MatMulV3L0C2Out l0C2Out_{MatMulV3L0C2Out::ON_THE_FLY};
    MatMulV3ApiLevel apiLevel_{MatMulV3ApiLevel::BASIC_LEVEL};
    MatMulV3Model model_{MatMulV3Model::BASIC};
    bool isSlice_{false};
    bool isSplitK_{false};

private:
    void ResetFullLoadLoadBalance();

    // 判断切分份数是否满足全载条件：3510在K内轴512B对齐时允许cnt==aicNum，9201/9202要求cnt>aicNum
    bool CheckFullLoadCnt(uint64_t cnt, bool isKAligned) const;
    void CalcTailBasicBlockBL1Full();
    void CalcTailBasicBlockAL1Full();
    bool CheckBL1FullLoad() const;
    bool CheckAL1FullLoad() const;
    void CheckApiLevelAndModel();
};
} // namespace matmul_v3_advanced
} // namespace optiling
