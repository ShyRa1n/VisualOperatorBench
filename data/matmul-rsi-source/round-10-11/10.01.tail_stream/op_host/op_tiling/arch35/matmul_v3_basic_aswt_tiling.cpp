/**
 * Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
 * This program is free software, you can redistribute it and/or modify it under the terms and conditions of
 * CANN Open Software License Agreement Version 2.0 (the "License").
 * Please refer to the License for details. You may not use this file except in compliance with the License.
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
 * See LICENSE in the root of the software repository for the full text of the License.
 */

/* !
 * \file matmul_v3_basic_aswt_tiling.cpp
 * \brief
 */
#include "matmul_v3_basic_aswt_tiling.h"
#include "matmul_v3_tiling_helper.h"
#include "matmul_v3_tiling_strategy.h"
#include "./matmul_tiling_registry.h"
#include "matmul/common/op_host/math_util_nn.h"

using Ops::NN::MathUtil;

namespace optiling {
namespace matmul_v3_advanced {
using namespace strategy;

#ifndef RSI_PANEL_BALANCE
#define RSI_PANEL_BALANCE 0
#endif
static_assert(RSI_PANEL_BALANCE == 0 || RSI_PANEL_BALANCE == 1);

#if RSI_PANEL_BALANCE
namespace {
// Keep the native M grid and K partitions. Compact its aligned row size,
// then exchange capacity for wider N only when this avoids a whole wave.
bool BalanceAswtPanels(const MatmulV3CompileInfo& ci, const MatMulV3Args& args, const MatMulV3RunInfo& run,
                       uint64_t& proposedM, uint64_t& proposedN)
{
    const uint64_t cores = ci.aicNum;
    const uint64_t m = run.mL1;
    const uint64_t n = run.nL1;
    const uint64_t k = run.baseK;
    const uint64_t width = args.aDtypeSize;
    if (ci.npuArch != NpuArch::DAV_3510 || cores == 0 || run.usedCoreNum != cores ||
        args.isATrans || !args.isBTrans || args.hasBias || args.hasScale || args.batchInfo != nullptr ||
        args.aType != args.bType || args.aType != args.cType || width == 0 || width != args.bDtypeSize ||
        m == 0 || n == 0 || k == 0 || run.baseM != m || run.baseN != n || args.kValue < args.mValue ||
        run.l1BufferNum != DB_SIZE || run.dbL0C != 1UL || run.stepKa == 0 || run.stepKa != run.stepKb ||
        run.mBaseTailSplitCnt != 1UL || run.nBaseTailSplitCnt != 1UL || k % BASIC_BLOCK_SIZE_16 != 0) {
        return false;
    }
    const uint64_t panel = k * std::min(run.stepKa, 4UL);
    const uint64_t rows = MathUtil::CeilDivision(args.mValue, m);
    const uint64_t cols = MathUtil::CeilDivision(args.nValue, n);
    if (rows < DB_SIZE || cols < cores || args.mValue % m == 0 || args.kValue % panel != 0 ||
        panel * width % BASIC_BLOCK_K_256_BYTE != 0) {
        return false;
    }
    const uint64_t compact = ops::CeilAlign(MathUtil::CeilDivision(args.mValue, rows), BASIC_BLOCK_SIZE_16);
    if (compact > m || MathUtil::CeilDivision(args.mValue, compact) != rows ||
        compact * k * width * DB_SIZE > ci.l0ASize ||
        (m == BASIC_BLOCK_SIZE_256 && compact != m)) {
        // Preserve the native split of a full M tile into two L0C halves.
        return false;
    }
    // The native CalL1Tiling reserves at most a quarter of L1 per operand
    // per stage. Only the original K depth is consumed by this Tensor API.
    const uint64_t perSide = ci.l1Size / DB_SIZE / NUM_TWO / panel / width;
    const uint64_t maxN = std::min({ci.l0BSize / DB_SIZE / k / width,
                                    ci.l0CSize / DATA_SIZE_FP32 / compact, perSide});
    if (compact > perSide || n > maxN) {
        return false;
    }
    const uint64_t oldWaves = MathUtil::CeilDivision(rows * cols, cores);
    uint64_t bestWaves = oldWaves;
    uint64_t bestN = 0;
    for (uint64_t b = n; b <= maxN && b < args.nValue; b += BASIC_BLOCK_SIZE_16) {
        const uint64_t newCols = MathUtil::CeilDivision(args.nValue, b);
        const uint64_t waves = MathUtil::CeilDivision(rows * newCols, cores);
        // Both operands have K as inner dimension. Common K and dtype
        // factors cancel in the critical-path panel and padded MAC costs.
        if (rows * newCols < cores || (b > n && waves >= bestWaves) ||
            waves * compact * b >= oldWaves * m * n || waves * (compact + b) >= oldWaves * (m + n) ||
            compact * b * DATA_SIZE_FP32 * DB_SIZE <= ci.l0CSize) {
            continue;
        }
        bestWaves = waves;
        bestN = b;
    }
    if (bestN == 0) {
        return false;
    }

    proposedM = compact;
    proposedN = bestN;
    return true;
}

struct PanelPeak {
    uint64_t lower, upper, waves, lastM, mParts, nParts, remaining;
};

uint64_t AlignedPanel(uint64_t n)
{
    return ops::CeilAlign(n, BASIC_BLOCK_SIZE_16);
}

// Compare padded per-core MACs divided by K, with K and reduction order fixed.
// In a single ASW window a core walks rows in strides of 'cores' modulo 'rows'.
// Coprime strides visit the short row once per cycle. Otherwise some cores
// never visit it. The first 'rows' cores avoid the last partial N column in
// every complete wave because 2*rows <= cores.
PanelPeak EstimatePanelPeak(const MatMulV3Args& args, uint64_t cores, uint64_t rows, bool coprime,
                            uint64_t m, uint64_t n, uint64_t mParts, uint64_t nParts)
{
    const uint64_t cols = MathUtil::CeilDivision(args.nValue, n);
    const uint64_t full = rows * cols / cores;
    const uint64_t rem = rows * cols % cores;
    const uint64_t lastM = args.mValue - (rows - 1) * m;
    const uint64_t lastN = args.nValue - (cols - 1) * n;
    // Match scheduler normalization, including subtiles shorter than a split.
    mParts = MathUtil::CeilDivision(lastM, MathUtil::CeilDivision(lastM, mParts));
    nParts = MathUtil::CeilDivision(lastN, MathUtil::CeilDivision(lastN, nParts));
    const uint64_t deficit = m - AlignedPanel(lastM);
    const uint64_t height = full * m - (coprime ? full / rows * deficit : 0UL);
    PanelPeak cost{height * n, height * n, full, lastM, mParts, nParts, rem};
    if (rem != 0) {
        ++cost.waves;
        const uint64_t width = AlignedPanel(MathUtil::CeilDivision(rem <= rows ? lastN : n, nParts));
        cost.upper += width * AlignedPanel(MathUtil::CeilDivision(rem == 1 ? lastM : m, mParts));
        // Core zero witnesses a lower bound on actual work including its first split.
        const bool extra = coprime && cores % rows != 1 && full % rows != 0;
        const uint64_t h = AlignedPanel(MathUtil::CeilDivision(rem % rows == 1 ? lastM : m, mParts));
        cost.lower = std::max(cost.lower, (height - (extra ? deficit : 0UL)) * n + h * width);
    }
    return cost;
}

bool NoExtraRowPadding(uint64_t oldM, uint64_t newM, uint64_t parts)
{
    const uint64_t u = MathUtil::CeilDivision(oldM, parts);
    const uint64_t v = MathUtil::CeilDivision(newM, parts);
    const uint64_t prior = parts - 1;
    if (u * prior >= oldM || v * prior >= newM) {
        return false;
    }
    const uint64_t x = AlignedPanel(u) * prior + AlignedPanel(oldM - u * prior) - AlignedPanel(oldM);
    const uint64_t y = AlignedPanel(v) * prior + AlignedPanel(newM - v * prior) - AlignedPanel(newM);
    return y <= x;
}

bool PreferPanelPeak(const PanelPeak& before, const PanelPeak& after, uint64_t rows,
                     uint64_t m, uint64_t n, uint64_t nextM, uint64_t nextN)
{
    if (after.upper >= before.lower) {
        return false;
    }
    if (after.waves < before.waves) {
        return true;
    }
    if (nextN != n || before.mParts != after.mParts || before.nParts != after.nParts ||
        (before.nParts > 1 && before.remaining % rows != 0)) {
        return false;
    }
    return before.mParts == 1 || (NoExtraRowPadding(m, nextM, before.mParts) &&
                                  NoExtraRowPadding(before.lastM, after.lastM, before.mParts));
}

// Unpadded input panel count in units of K * element size. The final
// partial wave covers a suffix of a single, column-major ASW window.
uint64_t PanelReadCost(const PanelPeak& p, const MatMulV3Args& args, uint64_t rows, uint64_t m, uint64_t n)
{
    const uint64_t cols = MathUtil::CeilDivision(args.nValue, n);
    const uint64_t coveredRows = p.remaining * m -
        MathUtil::CeilDivision(p.remaining, rows) * (m - p.lastM);
    const uint64_t coveredCols = p.remaining * n -
        std::min(p.remaining, rows) * (cols * n - args.nValue);
    return args.mValue * cols + args.nValue * rows +
           coveredRows * (p.nParts - 1) + coveredCols * (p.mParts - 1);
}

bool BandPadding(const PanelPeak& p, uint64_t rows, uint64_t m, uint64_t& extra)
{
    const uint64_t big = MathUtil::CeilDivision(m, p.mParts);
    const uint64_t small = MathUtil::CeilDivision(p.lastM, p.mParts);
    const uint64_t prior = p.mParts - 1;
    if (prior * big >= m || prior * small >= p.lastM) {
        return false;
    }
    const uint64_t mainExcess = AlignedPanel(big) * prior + AlignedPanel(m - prior * big) - AlignedPanel(m);
    const uint64_t lastExcess = AlignedPanel(small) * prior +
        AlignedPanel(p.lastM - prior * small) - AlignedPanel(p.lastM);
    extra = (rows - 1) * mainExcess + lastExcess;
    return true;
}

bool PreferJointCost(const PanelPeak& before, const PanelPeak& after, const MatMulV3Args& args,
                     uint64_t rows, uint64_t m, uint64_t n, uint64_t nextM, uint64_t nextN, bool splitM)
{
    if (PreferPanelPeak(before, after, rows, m, n, nextM, nextN)) {
        return true;
    }
    if (after.waves == before.waves) {
        // For complete row bands, the aligned excess can move between the
        // main and last row without adding any work to the full band.
        if (after.upper >= before.lower || nextN != n || before.remaining % rows != 0 ||
            before.mParts != after.mParts || before.nParts != after.nParts || before.nParts < 2) {
            return false;
        }
        uint64_t oldPadding = 0;
        uint64_t newPadding = 0;
        return BandPadding(before, rows, m, oldPadding) && BandPadding(after, rows, nextM, newPadding) &&
               newPadding <= oldPadding;
    }
    // Only credit repeated panel reads that actually disappear. A split M
    // would also reload B into L0B. NZ subtile alignment can elide splits.
    if (splitM || args.bFormat != ge::FORMAT_ND || after.waves >= before.waves ||
        before.remaining == 0 || (before.mParts == 1 && before.nParts == 1) ||
        after.mParts != 1 || after.nParts != 1) {
        return false;
    }
    const uint64_t cols = MathUtil::CeilDivision(args.nValue, n);
    const uint64_t lastN = args.nValue - (cols - 1) * n;
    if (before.lastM <= before.mParts * (before.mParts - 1) ||
        lastN <= before.nParts * (before.nParts - 1)) {
        return false;
    }
    const uint64_t prior = PanelReadCost(before, args, rows, m, n);
    const uint64_t proposed = PanelReadCost(after, args, rows, nextM, nextN);
    // Compare ratios via checked products. No tuned penalty or shape list.
    return proposed > 0 && proposed < prior && after.upper <= UINT64_MAX / proposed &&
           before.lower <= UINT64_MAX / prior && after.upper * proposed < before.lower * prior;
}
} // namespace
#endif

// 注册BASIC_ASWT作为基础API实现的模板策略
MM_REGISTER_TILING_TEMPLATE(MatMulV3, MatMulV3BasicAswtTiling, DAV_3510, BASIC_ASWT);
MM_REGISTER_TILING_TEMPLATE(MatMulV3, MatMulV3BasicAswtTiling, DAV_9201, BASIC_ASWT);
MM_REGISTER_TILING_TEMPLATE(MatMulV3, MatMulV3BasicAswtTiling, DAV_9202, BASIC_ASWT);
MM_REGISTER_TILING_TEMPLATE(MatMulV3, MatMulV3BasicAswtTiling, DAV_RESV, BASIC_ASWT); // supportMmadS8S4平台

bool MatMulV3BasicAswtTiling::IsCapable()
{
    OP_LOGI(args_.opName, "operator launched with BasicAswt module.");
    return true;
}

void MatMulV3BasicAswtTiling::ResetFullLoadLoadBalance()
{
    // 全载模板需重置负载均衡计算
    runInfo_.mBaseTailSplitCnt = 1UL;
    runInfo_.nBaseTailSplitCnt = 1UL;
    runInfo_.tailInfo.mTailMain = 0UL;
    runInfo_.tailInfo.nTailMain = 0UL;
}

bool MatMulV3BasicAswtTiling::CheckFullLoadCnt(uint64_t cnt, bool isKAligned) const
{
    if (compileInfo_.npuArch == Ops::Base::DAV_9201 || compileInfo_.npuArch == Ops::Base::DAV_9202) {
        // 9201/9202：要求切分份数大于核数
        return cnt > compileInfo_.aicNum;
    }
    // 3510：K内轴512B对齐时允许cnt等于核数
    return cnt > compileInfo_.aicNum || (isKAligned && cnt == compileInfo_.aicNum);
}

bool MatMulV3BasicAswtTiling::CheckAL1FullLoad() const
{
    // 非连续slice不支持全载
    if (isSlice_) {
        return false;
    }
    // FP32切K不支持全载
    if (isSplitK_) {
        return false;
    }
    // 不支持Fixpipe优化
    if (l0C2Out_ != MatMulV3L0C2Out::ON_THE_FLY) {
        return false;
    }
    // 不支持CubeBound
    if (runInfo_.cubeBoundParam <= runInfo_.cubeBoundEdge) {
        OP_LOGD(args_.opName, "The shape already cubebound, no need do al1 full load.");
        return false;
    }
    // 不支持搬运量无减少
    uint64_t mCnt = MathUtil::CeilDivision(args_.mValue, runInfo_.singleCoreM);
    uint64_t nCnt = MathUtil::CeilDivision(args_.nValue, runInfo_.singleCoreN);
    bool isKInner = !args_.isATrans && args_.isBTrans;
    bool isKAligned = isKInner && (args_.kValue * args_.aDtypeSize % BASIC_BLOCK_K_512_BYTE == 0);
    if (!CheckFullLoadCnt(nCnt, isKAligned)) {
        return false;
    }
    // 不支持Fixp Bound多轮场景
    if (args_.kValue <= BASIC_BLOCK_SIZE_128 && mCnt != 1) {
        return false;
    }
    // 不超L1 Buffer
    uint64_t mAlignedValue = ops::CeilAlign(args_.mValue, BASIC_BLOCK_SIZE_16);
    uint64_t kAlignedValue = ops::CeilAlign(args_.kValue, BASIC_BLOCK_SIZE_16);
    uint64_t aL1Size = mAlignedValue * kAlignedValue * args_.aDtypeSize;
    uint64_t biasSize = args_.hasBias ? runInfo_.baseN * DB_SIZE * GetSizeByDataType(args_.biasType) : 0;
    // 全载数据不超过3/4 L1 Buffer
    if ((aL1Size + biasSize) > compileInfo_.l1Size * 3UL / 4UL) {
        return false;
    }
    OP_LOGI(args_.opName, "MatMulV3 tiling enable state is DoAL1FullLoad.");
    return true;
}

bool MatMulV3BasicAswtTiling::CheckBL1FullLoad() const
{
    // 非连续slice不支持全载
    if (isSlice_) {
        return false;
    }
    // FP32切K不支持全载
    if (isSplitK_) {
        return false;
    }
    // 不支持CubeBound
    if (runInfo_.cubeBoundParam <= runInfo_.cubeBoundEdge) {
        OP_LOGD(args_.opName, "The shape already cubebound, no need do bl1 full load.");
        return false;
    }
    // 不支持搬运量无减少
    uint64_t mCnt = MathUtil::CeilDivision(args_.mValue, runInfo_.singleCoreM);
    uint64_t nCnt = MathUtil::CeilDivision(args_.nValue, runInfo_.singleCoreN);
    bool isKInner = !args_.isATrans && args_.isBTrans;
    bool isKAligned = isKInner && (args_.kValue * args_.aDtypeSize % BASIC_BLOCK_K_512_BYTE == 0);
    if (!CheckFullLoadCnt(mCnt, isKAligned)) {
        return false;
    }
    // 不超L1 Buffer
    uint64_t nAlignedValue = ops::CeilAlign(args_.nValue, BASIC_BLOCK_SIZE_16);
    uint64_t kAlignedValue = ops::CeilAlign(args_.kValue, BASIC_BLOCK_SIZE_16);
    uint64_t bL1Size = nAlignedValue * kAlignedValue * args_.bDtypeSize;
    uint64_t biasSize = args_.hasBias ? nAlignedValue * GetSizeByDataType(args_.biasType) : 0;
    // 全载数据不超过3/4 L1 Buffer
    if ((bL1Size + biasSize) > compileInfo_.l1Size * 3UL / 4UL) {
        return false;
    }
    OP_LOGI(args_.opName, "MatMulV3 tiling enable state is DoBL1FullLoad.");
    return true;
}

void MatMulV3BasicAswtTiling::CalcTailBasicBlockAL1Full()
{
    uint64_t nCnt = MathUtil::CeilDivision(args_.nValue, runInfo_.baseN);
    uint64_t tailCnt = nCnt <= compileInfo_.aicNum ? 0UL : nCnt % compileInfo_.aicNum;
    runInfo_.tailInfo.mCnt = 1UL;
    runInfo_.tailInfo.nCnt = 1UL;

    if (tailCnt == 0UL) {
        return;
    }
    while ((runInfo_.tailInfo.nCnt + 1UL) * tailCnt <= compileInfo_.aicNum &&
           (args_.isBTrans || MathUtil::CeilDivision(runInfo_.baseN, runInfo_.tailInfo.nCnt) * args_.bDtypeSize >
                                  BASIC_BLOCK_K_128_BYTE)) {
        runInfo_.tailInfo.nCnt += 1UL;
    }
}

void MatMulV3BasicAswtTiling::CalcTailBasicBlockBL1Full()
{
    uint64_t mCnt = MathUtil::CeilDivision(args_.mValue, runInfo_.baseM);
    uint64_t tailCnt = mCnt <= compileInfo_.aicNum ? 0UL : mCnt % compileInfo_.aicNum;
    runInfo_.tailInfo.mCnt = 1UL;
    runInfo_.tailInfo.nCnt = 1UL;
    if (tailCnt == 0UL) {
        return;
    }
    while ((runInfo_.tailInfo.mCnt + 1UL) * tailCnt <= compileInfo_.aicNum &&
           (!args_.isATrans || MathUtil::CeilDivision(runInfo_.baseM, runInfo_.tailInfo.mCnt) * args_.aDtypeSize >
                                   BASIC_BLOCK_K_128_BYTE)) {
        runInfo_.tailInfo.mCnt += 1UL;
    }
}

void MatMulV3BasicAswtTiling::DoAL1FullLoad()
{
    ResetFullLoadLoadBalance();
    OP_LOGI(args_.opName, "MatMulV3 tiling enable state is DoAL1FullLoad.");

    uint64_t mAlignedValue = ops::CeilAlign(args_.mValue, BASIC_BLOCK_SIZE_16);
    uint64_t kAlignedValue = ops::CeilAlign(args_.kValue, BASIC_BLOCK_SIZE_16);
    runInfo_.stepM = MathUtil::CeilDivision(mAlignedValue, runInfo_.baseM);
    runInfo_.stepKa = MathUtil::CeilDivision(kAlignedValue, runInfo_.baseK);
    uint64_t aL1Size = mAlignedValue * kAlignedValue * args_.aDtypeSize;
    uint64_t biasSize = args_.hasBias ? runInfo_.baseN * DB_SIZE * GetSizeByDataType(args_.biasType) : 0;
    uint64_t remainL1Size = compileInfo_.l1Size - (aL1Size + biasSize);
    uint64_t maxBaseNWithL1 = remainL1Size / (runInfo_.baseK * args_.bDtypeSize * DB_SIZE);
    uint64_t maxBaseNWithL0cDb = compileInfo_.l0CSize / (runInfo_.baseM * DATA_SIZE_FP32 * DB_SIZE);
    uint64_t maxBaseN = ops::FloorAlign(std::min(maxBaseNWithL1, maxBaseNWithL0cDb), BASIC_BLOCK_SIZE_16);
    uint64_t balanceBaseN = !IsMatMulTiling(args_, compileInfo_.npuArch) ?
                                maxBaseN :
                                ops::CeilAlign(MathUtil::CeilDivision(args_.nValue, compileInfo_.aicNum),
                                               BASIC_BLOCK_SIZE_16);
    // 在已有baseN，最大baseN，负载均衡baseN中选择最小值
    runInfo_.baseN = std::min(runInfo_.baseN, std::min(maxBaseN, balanceBaseN));
    // N内轴时满足128B对齐
    uint64_t baseAlignUnit = BASIC_BLOCK_K_128_BYTE / args_.bDtypeSize;
    if (!args_.isBTrans && runInfo_.baseN > baseAlignUnit) {
        runInfo_.baseN = ops::FloorAlign(runInfo_.baseN, baseAlignUnit);
    }

    uint64_t maxStepKWithBufferLimit = remainL1Size / (runInfo_.baseK * runInfo_.baseN * DB_SIZE * args_.bDtypeSize);
    // stepK最大不超过4
    uint64_t maxStepK = std::min(
        std::min(MathUtil::CeilDivision(args_.kValue, runInfo_.baseK), maxStepKWithBufferLimit), 4UL);
    // B矩阵K为内轴，k_bl1不满足256B对齐，尝试baseK放大一倍， 提升B矩阵搬运效率
    if (args_.isBTrans && maxStepK == maxStepKWithBufferLimit &&
        maxStepK * runInfo_.baseK % BASIC_BLOCK_K_256_BYTE != 0 &&
        (runInfo_.baseK << 1) * runInfo_.baseM * args_.aDtypeSize * DB_SIZE <= compileInfo_.l0ASize) {
        runInfo_.baseK <<= 1;
        maxBaseNWithL1 = remainL1Size / (runInfo_.baseK * args_.bDtypeSize * DB_SIZE);
        uint64_t maxBaseNWithL0B = compileInfo_.l0BSize / (runInfo_.baseK * args_.bDtypeSize * DB_SIZE);
        runInfo_.baseN = std::min(runInfo_.baseN, maxBaseNWithL0B);
        runInfo_.stepKa = MathUtil::CeilDivision(kAlignedValue, runInfo_.baseK);
    }
    uint64_t stepK = 1;
    for (; stepK < maxStepK; stepK++) {
        uint64_t curKL1 = runInfo_.baseK * stepK;
        uint64_t usedL1Size = runInfo_.baseN * curKL1 * args_.bDtypeSize;
        // L1搬运量约束
        if (usedL1Size < L1_SINGLE_SIZE_LIMIT) {
            continue;
        }
        // K内轴时约束kL1 256B对齐，发挥带宽能力
        if (args_.isBTrans && curKL1 % (BASIC_BLOCK_K_256_BYTE / args_.bDtypeSize) != 0) {
            continue;
        }
        break;
    }
    runInfo_.stepKb = stepK;
    runInfo_.depthA1 = runInfo_.stepM * runInfo_.stepKa;
    runInfo_.depthB1 = runInfo_.stepKb * DB_SIZE;
    runInfo_.singleCoreM = args_.mValue;
    runInfo_.singleCoreN = runInfo_.baseN;
    uint64_t bL14BufferSize = runInfo_.baseK * runInfo_.stepKb * runInfo_.baseN * args_.bDtypeSize *
                              BASIC_L1_BUFFER_NUM;
    uint64_t bias4BufferSize = biasSize / DB_SIZE * BASIC_L1_BUFFER_NUM;
    runInfo_.l1BufferNum = bL14BufferSize + aL1Size + bias4BufferSize > compileInfo_.l1Size ? DB_SIZE :
                                                                                              BASIC_L1_BUFFER_NUM;
    runInfo_.dbL0C = runInfo_.baseM * runInfo_.baseN * DATA_SIZE_FP32 * DB_SIZE <= compileInfo_.l0CSize ? DB_SIZE : 1UL;
    uint64_t nCore = MathUtil::CeilDivision(args_.nValue, runInfo_.baseN);
    uint64_t batchNum = IsMatMulTiling(args_, compileInfo_.npuArch) ? 1UL : args_.batchInfo->batchC;
    runInfo_.usedCoreNum = std::min(nCore * batchNum, compileInfo_.aicNum);
    CalcTailBasicBlockAL1Full();
    fullLoad_ = MatMulV3FullLoad::A_FULL_LOAD;
    return;
}

void MatMulV3BasicAswtTiling::DoBL1FullLoad()
{
    // 负载均衡屏蔽全载模板
    ResetFullLoadLoadBalance();
    OP_LOGI(args_.opName, "MatMulV3 tiling enable state is DoBL1FullLoad.");

    uint64_t nAlignedValue = ops::CeilAlign(args_.nValue, BASIC_BLOCK_SIZE_16);
    uint64_t kAlignedValue = ops::CeilAlign(args_.kValue, BASIC_BLOCK_SIZE_16);
    runInfo_.stepN = MathUtil::CeilDivision(nAlignedValue, runInfo_.baseN);
    runInfo_.stepKb = MathUtil::CeilDivision(kAlignedValue, runInfo_.baseK);
    uint64_t bL1Size = nAlignedValue * kAlignedValue * args_.bDtypeSize;
    uint64_t biasSize = args_.hasBias ? nAlignedValue * GetSizeByDataType(args_.biasType) : 0;
    uint64_t remainL1Size = compileInfo_.l1Size - (bL1Size + biasSize);
    uint64_t maxBaseMWithL1 = remainL1Size / (runInfo_.baseK * args_.aDtypeSize * DB_SIZE);
    uint64_t maxBaseMWithL0cDb = compileInfo_.l0CSize / (runInfo_.baseN * DATA_SIZE_FP32 * DB_SIZE);
    uint64_t maxBaseM = ops::FloorAlign(std::min(maxBaseMWithL1, maxBaseMWithL0cDb), BASIC_BLOCK_SIZE_16);
    uint64_t balanceBaseM = !IsMatMulTiling(args_, compileInfo_.npuArch) ?
                                maxBaseM :
                                ops::CeilAlign(MathUtil::CeilDivision(args_.mValue, compileInfo_.aicNum),
                                               BASIC_BLOCK_SIZE_16);
    runInfo_.baseM = std::min(runInfo_.baseM, std::min(maxBaseM, balanceBaseM));
    uint64_t baseAlignUnit = BASIC_BLOCK_K_128_BYTE / args_.bDtypeSize;
    if (args_.isATrans && runInfo_.baseM > baseAlignUnit) {
        runInfo_.baseM = ops::FloorAlign(runInfo_.baseM, baseAlignUnit);
    }

    uint64_t maxStepKWithBufferLimit = remainL1Size / (runInfo_.baseK * runInfo_.baseM * DB_SIZE * args_.aDtypeSize);
    // stepK最大不超过4
    uint64_t maxStepK = std::min(
        std::min(MathUtil::CeilDivision(args_.kValue, runInfo_.baseK), maxStepKWithBufferLimit), 4UL);
    // A矩阵K为内轴，k_al1不满足256B对齐，尝试baseK放大一倍
    if (!args_.isATrans && maxStepK == maxStepKWithBufferLimit &&
        maxStepK * runInfo_.baseK % BASIC_BLOCK_K_256_BYTE != 0 &&
        (runInfo_.baseK << 1) * runInfo_.baseN * args_.bDtypeSize * DB_SIZE <= compileInfo_.l0BSize) {
        runInfo_.baseK <<= 1;
        maxBaseMWithL1 = remainL1Size / (runInfo_.baseK * args_.aDtypeSize * DB_SIZE);
        uint64_t maxBaseMWithL0A = compileInfo_.l0ASize / (runInfo_.baseK * args_.aDtypeSize * DB_SIZE);
        runInfo_.baseM = std::min(runInfo_.baseM, maxBaseMWithL0A);
        runInfo_.stepKb = MathUtil::CeilDivision(kAlignedValue, runInfo_.baseK);
    }
    uint64_t stepK = 1;
    for (; stepK < maxStepK; stepK++) {
        uint64_t curKL1 = runInfo_.baseK * stepK;
        uint64_t usedL1Size = runInfo_.baseM * curKL1 * args_.aDtypeSize;
        if (usedL1Size < L1_SINGLE_SIZE_LIMIT) {
            continue;
        }
        if (!args_.isATrans && curKL1 % (BASIC_BLOCK_K_256_BYTE / args_.aDtypeSize) != 0) {
            continue;
        }
        break;
    }
    runInfo_.stepKa = stepK;
    runInfo_.depthA1 = runInfo_.stepKa * DB_SIZE;
    runInfo_.depthB1 = runInfo_.stepN * runInfo_.stepKb;
    runInfo_.singleCoreM = runInfo_.baseM;
    runInfo_.singleCoreN = args_.nValue;
    uint64_t aL14BufferSize = runInfo_.baseK * runInfo_.stepKa * runInfo_.baseM * args_.aDtypeSize *
                              BASIC_L1_BUFFER_NUM;
    uint64_t bias4BufferSize = biasSize / DB_SIZE * BASIC_L1_BUFFER_NUM;
    runInfo_.l1BufferNum = aL14BufferSize + bL1Size + bias4BufferSize > compileInfo_.l1Size ? DB_SIZE :
                                                                                              BASIC_L1_BUFFER_NUM;
    runInfo_.dbL0C = runInfo_.baseM * runInfo_.baseN * DATA_SIZE_FP32 * DB_SIZE <= compileInfo_.l0CSize ? DB_SIZE : 1UL;
    runInfo_.mixInfo.ubDB = MatMulV3TilingHelper::CalcUbDB(compileInfo_, runInfo_.baseM, runInfo_.baseN);
    uint64_t mCore = MathUtil::CeilDivision(args_.mValue, runInfo_.baseM);
    uint64_t batchNum = IsMatMulTiling(args_, compileInfo_.npuArch) ? 1UL : args_.batchInfo->batchC;
    runInfo_.usedCoreNum = std::min(mCore * batchNum, compileInfo_.aicNum);
    CalcTailBasicBlockBL1Full();
    fullLoad_ = MatMulV3FullLoad::B_FULL_LOAD;
    return;
}

void MatMulV3BasicAswtTiling::CheckApiLevelAndModel()
{
    bool isMatmul = strcmp(context_->GetNodeType(), "MatMulV3") == 0;
    apiLevel_ = (isMatmul && !args_.isAvoidTensorApi) ? MatMulV3ApiLevel::TENSOR_LEVEL : MatMulV3ApiLevel::BASIC_LEVEL;
    // 非连续3D M轴slice单独设置model=slice, 2D slice走BASIC由kernel运行时判断
    auto selfDimNum = context_->GetInputShape(0)->GetOriginShape().GetDimNum();
    if (isSlice_ && selfDimNum == NUM_THREE) {
        model_ = MatMulV3Model::SLICE;
    }
    // DAV_RESV当前只支持基础API
    if (compileInfo_.npuArch == NpuArch::DAV_RESV) {
        apiLevel_ = MatMulV3ApiLevel::BASIC_LEVEL;
        model_ = MatMulV3Model::BASIC;
    }
}

ge::graphStatus MatMulV3BasicAswtTiling::DoOpTiling()
{
    MatMulV3AswTiling::DoOpTiling();
    // Slice标记需要在全载和Fixpipe分支选择前统一初始化，避免分支遗漏拦截
    isSlice_ = MatMulV3TilingHelper::IsSelfNonContiguous(context_);
    bool isMatmul = strcmp(context_->GetNodeType(), "MatMulV3") == 0;
    bool isTensorApi = isMatmul && !args_.isAvoidTensorApi && compileInfo_.npuArch != NpuArch::DAV_RESV;
    isSplitK_ = MatMulV3TilingHelper::IsSplitSingleCoreK(compileInfo_, args_, isTensorApi);
    l0C2Out_ = MatMulV3TilingHelper::GetL0C2Out(compileInfo_, args_, runInfo_, isSplitK_, context_->GetPlatformInfo());
    if (CheckAL1FullLoad()) {
        DoAL1FullLoad();
        CheckApiLevelAndModel();
    } else if (CheckBL1FullLoad()) {
        DoBL1FullLoad();
        CheckApiLevelAndModel();
    } else if (l0C2Out_ == MatMulV3L0C2Out::ON_THE_FLY) {
        if (compileInfo_.npuArch != Ops::Base::DAV_9201 && compileInfo_.npuArch != Ops::Base::DAV_9202) {
            // 非fixpipe优化场景
            if (args_.isATrans && !args_.isBTrans) {
                uint64_t remainSizeForAL1BL1 = args_.hasBias ? (compileInfo_.l1Size - BIAS_TABLE_NUM * DATA_SIZE_FP32) :
                                                               compileInfo_.l1Size;
                runInfo_.stepKa = remainSizeForAL1BL1 / NUM_TWO / ((runInfo_.baseM + runInfo_.baseN) * runInfo_.baseK) /
                                  args_.aDtypeSize;
                runInfo_.stepKb = runInfo_.stepKa; // has bias, adjust stepK to suitable value
                runInfo_.depthA1 = runInfo_.stepKa * DB_SIZE;
                runInfo_.depthB1 = runInfo_.stepKb * DB_SIZE;
            }
        }
        if (isSplitK_) {
            runInfo_.splitKBase = MatMulV3TilingHelper::SelectSplitKBase(context_, args_.mValue, args_.nValue,
                                                                         args_.kValue, runInfo_.baseK);
            model_ = MatMulV3Model::BASIC_SPLIT_K;
        } else {
            runInfo_.splitKBase = args_.kValue;
        }
        CheckApiLevelAndModel();
        // 仅当kernel走block_mmad_matmul_basic.h(TensorAPI非切K的基础模板)时使能l0cdb，
        // 全载/fixpipe/切K/基础API分支kernel使用其他mmad block，暂不使能mL1/nL1，tiling参数按baseM/baseN推算
        if (isTensorApi && !isSplitK_ && (args_.aType == ge::DT_BF16 || args_.aType == ge::DT_FLOAT16)) {
            // baseM/baseN计算完成后同步mL1/nL1，tiling下发时直接使用
            runInfo_.mL1 = std::min(ops::CeilAlign(args_.mValue, BASIC_BLOCK_SIZE_16), runInfo_.baseM * runInfo_.stepM);
            runInfo_.nL1 = std::min(ops::CeilAlign(args_.nValue, BASIC_BLOCK_SIZE_16), runInfo_.baseN * runInfo_.stepN);
            // l0cdb门控：仅cubeBound场景（计算瓶颈，cubeBoundParam ≤ cubeBoundEdge）使能减半。
            const uint64_t kL1 = runInfo_.baseK * std::min(runInfo_.stepKa, 4UL);
            const bool isKL1Aligned = (args_.kValue % kL1 == 0UL) || (args_.kValue >= 1024UL);
            const bool isCubeBound = (runInfo_.cubeBoundParam <= runInfo_.cubeBoundEdge);
#if RSI_PANEL_BALANCE
            uint64_t nextM = 0;
            uint64_t nextN = 0;
            if (!isSlice_ && batchInfo_ == nullptr && model_ == MatMulV3Model::BASIC &&
                args_.mValue <= UINT32_MAX && args_.nValue <= UINT32_MAX &&
                BalanceAswtPanels(compileInfo_, args_, runInfo_, nextM, nextN)) {
                const uint64_t m = runInfo_.baseM;
                const uint64_t n = runInfo_.baseN;
                const uint64_t rows = MathUtil::CeilDivision(args_.mValue, m);
                const uint64_t cores = compileInfo_.aicNum;
                if (rows <= GetAswWindowLen() && rows * NUM_TWO <= cores) {
                    uint64_t x = cores;
                    uint64_t y = rows;
                    while (y != 0) {
                        const uint64_t r = x % y;
                        x = y;
                        y = r;
                    }
                    const auto oldTail = runInfo_.tailInfo;
                    const auto before = EstimatePanelPeak(args_, cores, rows, x == 1,
                                                          m, n, oldTail.mCnt, oldTail.nCnt);
                    // P253 CalcTailBasicBlock reads baseM/baseN and only writes tailInfo.
                    runInfo_.baseM = nextM;
                    runInfo_.baseN = nextN;
                    CalcTailBasicBlock();
                    const auto after = EstimatePanelPeak(args_, cores, rows, x == 1, nextM, nextN,
                                                         runInfo_.tailInfo.mCnt, runInfo_.tailInfo.nCnt);
                    const bool splitM = m == BASIC_BLOCK_SIZE_256 && isCubeBound && isKL1Aligned;
                    if (PreferJointCost(before, after, args_, rows, m, n, nextM, nextN, splitM)) {
                        runInfo_.singleCoreM = runInfo_.mL1 = nextM;
                        runInfo_.singleCoreN = runInfo_.nL1 = nextN;
                        runInfo_.mixInfo.ubDB = MatMulV3TilingHelper::CalcUbDB(compileInfo_, nextM, nextN);
                    } else {
                        runInfo_.baseM = m;
                        runInfo_.baseN = n;
                        runInfo_.tailInfo = oldTail;
                    }
                }
            }
#endif
            // If steady-state rereads outweigh the last wave, restore a full L1
            // row panel. Let the native L0C path split it for Fixpipe overlap.
            const uint64_t tile = BASIC_BLOCK_SIZE_256;
            const uint64_t cores = compileInfo_.aicNum;
            if (isCubeBound && isKL1Aligned && cores != 0 && !isSlice_ && batchInfo_ == nullptr &&
                model_ == MatMulV3Model::BASIC && compileInfo_.npuArch == NpuArch::DAV_3510 &&
                args_.aType == ge::DT_BF16 && args_.aType == args_.bType && args_.aType == args_.cType &&
                !args_.hasBias && !args_.hasScale && !args_.isATrans && !args_.isBTrans &&
                args_.mValue <= UINT32_MAX && args_.nValue <= UINT32_MAX &&
                args_.nValue >= tile * cores && args_.nValue % BASIC_BLOCK_SIZE_16 == 0 &&
                args_.mValue >= tile * cores && runInfo_.usedCoreNum == cores &&
                runInfo_.stepM == 1 && runInfo_.stepN == 1 && runInfo_.baseM < tile &&
                runInfo_.baseM > tile / DB_SIZE && runInfo_.baseN == tile &&
                runInfo_.dbL0C == 1 && runInfo_.l1BufferNum == DB_SIZE &&
                runInfo_.mBaseTailSplitCnt == 1 && runInfo_.nBaseTailSplitCnt == 1 &&
                runInfo_.stepKa == runInfo_.stepKb && kL1 != 0 && args_.kValue % kL1 == 0 &&
                tile * kL1 * (args_.aDtypeSize + args_.bDtypeSize) * DB_SIZE <= compileInfo_.l1Size &&
                tile * runInfo_.baseK * args_.aDtypeSize * DB_SIZE <= compileInfo_.l0ASize &&
                tile * tile * DATA_SIZE_FP32 <= compileInfo_.l0CSize) {
                const uint64_t oldRows = MathUtil::CeilDivision(args_.mValue, runInfo_.baseM);
                const uint64_t newRows = MathUtil::CeilDivision(args_.mValue, tile);
                const uint64_t cols = MathUtil::CeilDivision(args_.nValue, tile);
                // Charge one extra wave for final imbalance.
                if ((oldRows - newRows) * cols > cores) {
                    runInfo_.baseM = runInfo_.singleCoreM = runInfo_.mL1 = tile;
                    CalcTailBasicBlock();
                    runInfo_.mixInfo.ubDB = MatMulV3TilingHelper::CalcUbDB(compileInfo_, tile, tile);
                }
            }
            if (runInfo_.mL1 == BASIC_BLOCK_SIZE_256 && isCubeBound && isKL1Aligned) {
                // mL1为256时baseM减半，L1内仍驻留256行A矩阵，同时开启L0C双缓冲
                runInfo_.baseM = runInfo_.mL1 / DB_SIZE;
            }
        }
    } else {
        // 非全载fixpipe优化场景支持非连续sliceM
        CheckApiLevelAndModel();
    }
    return ge::GRAPH_SUCCESS;
}

uint64_t MatMulV3BasicAswtTiling::GetTilingKey() const
{
    MatMulV3TilingKey tmp = MatMulV3TilingKey();
    MatMulV3TilingKey& tilingKey = tilingKeyObj == nullptr ? tmp : *tilingKeyObj;
    return tilingKey.SetTrans(args_.isATrans, args_.isBTrans)
        .SetFullLoad(fullLoad_)
        .SetModel(model_)
        .SetL0C2Out(l0C2Out_)
        .SetApiLevel(apiLevel_)
        .GetTilingKey();
}

ge::graphStatus MatMulV3BasicAswtTiling::GetTilingData(TilingResult& tiling) const
{
    const auto status = GetTilingDataImpl<MatMulV3BasicTilingData>(tiling);
    // Preserve the incumbent's cache hint and all non-basic dispatches.
    if (status != ge::GRAPH_SUCCESS || compileInfo_.npuArch != NpuArch::DAV_3510 ||
        batchInfo_ != nullptr || args_.hasBias || args_.hasScale || args_.hasX3Input ||
        isSlice_ || isSplitK_ || args_.isATrans || !args_.isBTrans ||
        args_.aType != ge::DT_BF16 || args_.bType != args_.aType || args_.cType != args_.aType ||
        args_.aFormat != ge::FORMAT_ND || args_.outFormat != ge::FORMAT_ND ||
        (args_.bFormat != ge::FORMAT_ND && args_.bFormat != ge::FORMAT_FRACTAL_NZ) ||
        apiLevel_ != MatMulV3ApiLevel::TENSOR_LEVEL || model_ != MatMulV3Model::BASIC ||
        fullLoad_ != MatMulV3FullLoad::NONE_FULL_LOAD || l0C2Out_ != MatMulV3L0C2Out::ON_THE_FLY) {
        return status;
    }
    auto& d = *static_cast<MatMulV3BasicTilingData*>(tiling.tilingData.get());
    const uint64_t m = d.mL1, n = d.nL1, k = d.kL1;
    const uint64_t cores = d.usedCoreNum;
    const uint64_t width = args_.aDtypeSize;
    if (!m || !n || !k || !d.k || !d.m || !d.n || !width || !cores || !compileInfo_.l2Size ||
        d.l2CacheDisable != L2CacheMode::L2_CACHE_DEFAULT || cores != compileInfo_.aicNum ||
        d.baseM != m || d.baseN != n || d.l1BufferNum != DB_SIZE || d.mmadParam != 0 ||
        d.srcNdStride != 1 || d.rowStride != d.k || d.innerBatch > 1 || d.skSingleCoreK != d.k ||
        d.mBaseTailSplitCnt != 1 || d.nBaseTailSplitCnt != 1 || d.k % k != 0 ||
        d.n % BASIC_BLOCK_SIZE_16 != 0 || d.k * width % ALIGN_128 != 0 || k * width % ALIGN_128 != 0) {
        return status;
    }
    // Express capacity in complete K rows to avoid a large M*N*K product.
    const uint64_t l2Rows = compileInfo_.l2Size / (d.k * width);
    // Only the final partial wave shares B across split M tasks.
    // Count its additional B reads conservatively, even if some tasks are empty.
    const uint64_t cols = MathUtil::CeilDivision(static_cast<uint64_t>(d.n), n);
    const uint64_t tail = cols % cores;
    if (d.m <= m && d.mTailCnt > 1 && tail && cols > cores && d.m <= l2Rows) {
        const uint64_t streamed = (cols - tail) * n;
        const uint64_t repeated = (d.n - streamed) * (d.mTailCnt - 1UL);
        if (streamed > l2Rows && streamed - l2Rows > repeated) {
            d.l2CacheDisable = L2CacheMode::B_L2_CACHE_DISABLE;
        }
    }
    return status;
}
} // namespace matmul_v3_advanced
} // namespace optiling
