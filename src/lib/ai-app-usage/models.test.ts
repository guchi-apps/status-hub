import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { canonicalModelId, estimateCostUsd, findModel, listModels, modelLabel, normalizeModelLabel, sortModelsForDisplay } from "@/lib/ai-app-usage/models"
import { TYPESAFE_INPUT_USD_PER_MILLION_TOKENS } from "@/lib/ai-usage/typesafe"

const NONE = { cacheReadTokens: 0, cacheWriteTokens: 0 }

describe("findModel", () => {
    it("日付付きのIDや派生名も同じモデルとして引く", () => {
        assert.equal(findModel("claude-haiku-4-5-20251001")?.id, "claude-haiku-4-5")
        assert.equal(findModel("Jev-1")?.id, "jev")
        assert.equal(canonicalModelId("claude-opus-5"), "claude-opus-5")
    })

    it("前方一致は区切りの - を挟むものだけ（別のモデル名を巻き込まない）", () => {
        assert.equal(findModel("claude-opus-50"), null)
        assert.equal(findModel("jevons"), null)
    })

    it("別モデルのIDへの前方一致にはならず、完全一致するモデルとして引ける（#362）", () => {
        // "claude-opus-5-5"（Opus 5.5）は "claude-opus-5"（Opus 5）への前方一致にも
        // 当てはまってしまう文字列だが、別モデルとして単価が異なるため巻き込んではいけない
        assert.equal(findModel("claude-opus-5-5")?.id, "claude-opus-5-5")
        assert.equal(findModel("claude-opus-5")?.id, "claude-opus-5")
    })

    it("GPT-5.6のSol・Terra・LunaとFable 5.1も一覧から引ける（#418）", () => {
        assert.equal(findModel("gpt-5.6-sol")?.id, "gpt-5.6-sol")
        assert.equal(modelLabel("gpt-5.6-terra"), "GPT-5.6 Terra")
        assert.equal(findModel("gpt-5.6-luna")?.id, "gpt-5.6-luna")
        assert.equal(findModel("claude-fable-5-1")?.id, "claude-fable-5-1")
        // 使わなくなった・これから使うモデルの行も残っている
        assert.equal(findModel("gpt-6-sol")?.id, "gpt-6-sol")
    })

    it("issue-deckが返すモデルは、前方一致で別のモデルに寄らず自分の行で引ける（#844）", () => {
        // 以前は claude-sonnet-5-5 が claude-sonnet-5（Sonnet 5）に前方一致で合算されていた
        assert.equal(findModel("claude-sonnet-5-5")?.id, "claude-sonnet-5-5")
        assert.equal(findModel("claude-sonnet-5")?.id, "claude-sonnet-5")
        assert.equal(findModel("claude-fable-5-2")?.id, "claude-fable-5-2")
        assert.equal(findModel("claude-fable-5-1")?.id, "claude-fable-5-1")
        assert.equal(findModel("claude-fable-5")?.id, "claude-fable-5")
        assert.equal(findModel("claude-haiku-5-5")?.id, "claude-haiku-5-5")
        for (const id of ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-5.5", "gpt-5.4", "deepseek-flash", "deepseek-v4-pro"]) {
            assert.equal(findModel(id)?.id, id)
        }
        assert.equal(modelLabel("deepseek-flash"), "DeepSeek Flash")
        // Sonnet 5.5 はキャッシュ読出が Sonnet 5 と違う（$0.1 と $0.2）
        assert.equal(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 }), 0.1)
    })

    it("一覧に無いモデルは名前をそのまま出し、集計のキーも変えない", () => {
        assert.equal(findModel("gpt-9"), null)
        assert.equal(modelLabel("gpt-9"), "gpt-9")
        assert.equal(canonicalModelId("gpt-9"), "gpt-9")
    })

    it("GPT-6のSol・Lunaも一覧から引ける（#377）", () => {
        assert.equal(findModel("gpt-6-sol")?.id, "gpt-6-sol")
        assert.equal(modelLabel("gpt-6-sol"), "GPT-6 Sol")
        assert.equal(findModel("gpt-6-luna")?.id, "gpt-6-luna")
        assert.equal(modelLabel("gpt-6-luna"), "GPT-6 Luna")
    })
})

describe("estimateCostUsd", () => {
    it("入力・出力・キャッシュをそれぞれの単価で換算する", () => {
        // Opus 5: 入力 $5 / 出力 $25 / 書き込み $6.25 / 読み出し $0.5（100万トークンあたり）
        const cost = estimateCostUsd("claude-opus-5", {
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 2_000_000,
            cacheWriteTokens: 400_000,
        })
        assert.ok(cost !== null)
        assert.ok(Math.abs(cost - (5 + 2.5 + 1 + 2.5)) < 1e-9)
    })

    it("Opus 5.5は別単価（Opus 5より安い）として計算する（#362）", () => {
        // Opus 5.5: 入力 $4 / 出力 $20 / 書き込み $5 / 読み出し $0.2（100万トークンあたり）
        const cost = estimateCostUsd("claude-opus-5-5", {
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 2_000_000,
            cacheWriteTokens: 400_000,
        })
        assert.ok(cost !== null)
        assert.ok(Math.abs(cost - (4 + 2 + 0.4 + 2)) < 1e-9)
    })

    it("Opus 5.6・Sonnet 5.6は旧世代への前方一致ではなく自分の単価で計算する（#875）", () => {
        // 単価の列がそれぞれ分かるよう、種類ごとに100万トークンで確かめる
        const only = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
            ({ inputTokens: 0, outputTokens: 0, ...NONE, [key]: 1_000_000 })
        for (const [id, label, input, output, cacheWrite, cacheRead] of [
            ["claude-opus-5-6", "Opus 5.6", 4, 20, 5, 0.2],
            ["claude-sonnet-5-6", "Sonnet 5.6", 2, 10, 2.5, 0.1],
        ] as const) {
            assert.equal(modelLabel(id), label)
            assert.equal(findModel(`${id}-20261201`)?.id, id)
            assert.equal(estimateCostUsd(id, only("inputTokens")), input)
            assert.equal(estimateCostUsd(id, only("outputTokens")), output)
            assert.equal(estimateCostUsd(id, only("cacheWriteTokens")), cacheWrite)
            assert.equal(estimateCostUsd(id, only("cacheReadTokens")), cacheRead)
        }
    })

    it("単価に無いモデルは推測せず null", () => {
        assert.equal(estimateCostUsd("gpt-9", { inputTokens: 10, outputTokens: 10, ...NONE }), null)
    })

    it("出力が有料のモデルで出力トークンが不明なら、入力だけの金額を出さず null", () => {
        assert.equal(estimateCostUsd("claude-sonnet-5", { inputTokens: 1_000_000, outputTokens: null, ...NONE }), null)
    })

    it("Jevは出力が無料なので、出力トークンが不明でも入力単価だけで計算できる", () => {
        assert.equal(
            estimateCostUsd("jev", { inputTokens: 1_000_000, outputTokens: null, ...NONE }),
            TYPESAFE_INPUT_USD_PER_MILLION_TOKENS
        )
    })

    it("GPT-6 Sol・Lunaもそれぞれの単価で計算する（#377）", () => {
        // Sol: 入力 $2 / 出力 $10 / 書き込み $2.5 / 読み出し $0.2（100万トークンあたり）
        const sol = estimateCostUsd("gpt-6-sol", {
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 2_000_000,
            cacheWriteTokens: 400_000,
        })
        assert.ok(sol !== null)
        assert.ok(Math.abs(sol - (2 + 1 + 0.4 + 1)) < 1e-9)

        // Luna: 入力 $0.1 / 出力 $0.5 / 書き込み $0.125 / 読み出し $0.01（100万トークンあたり）
        const luna = estimateCostUsd("gpt-6-luna", {
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 2_000_000,
            cacheWriteTokens: 400_000,
        })
        assert.ok(luna !== null)
        assert.ok(Math.abs(luna - (0.1 + 0.05 + 0.02 + 0.05)) < 1e-9)
    })

    it("GPT-5.6系とFable 5.1はそれぞれの単価で計算する（#418）", () => {
        const tokens = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 2_000_000, cacheWriteTokens: 400_000 }
        const near = (actual: number | null, expected: number) => {
            assert.ok(actual !== null)
            assert.ok(Math.abs(actual - expected) < 1e-9)
        }
        near(estimateCostUsd("gpt-5.6-sol", tokens), 4 + 2 + 0.8 + 1.6)
        near(estimateCostUsd("gpt-5.6-terra", tokens), 2 + 1.2 + 0.4 + 0.8)
        near(estimateCostUsd("gpt-5.6-luna", tokens), 0.2 + 0.12 + 0.04 + 0.08)
        near(estimateCostUsd("claude-fable-5-1", tokens), 10 + 5 + 0.5 + 5)
    })
})

describe("listModels", () => {
    it("IDが重複せず、どの行も findModel で自分自身に引き当たる", () => {
        const models = listModels()
        assert.equal(new Set(models.map((info) => info.id)).size, models.length)
        for (const info of models) assert.equal(findModel(info.id), info)
    })

    it("返した配列を書き換えても元の一覧は変わらない", () => {
        const before = listModels().length
        ;(listModels() as unknown[]).pop()
        assert.equal(listModels().length, before)
    })

    it("GPT-6系も公式で確かめたので出典未確認の注記を持たない（#844）", () => {
        assert.equal(findModel("gpt-5.6-sol")?.note, undefined)
        assert.equal(findModel("gpt-6-sol")?.note, undefined)
        assert.equal(findModel("claude-opus-5")?.note, undefined)
    })
})

describe("表示名の統一と並び順（#570）", () => {
    it("Anthropicの先頭の「Claude 」を外し、OpenAIのIDは見出しの形にする", () => {
        assert.equal(normalizeModelLabel("Anthropic", "Claude Sonnet 5.5"), "Sonnet 5.5")
        assert.equal(normalizeModelLabel("Anthropic", "Opus 5"), "Opus 5")
        assert.equal(normalizeModelLabel("OpenAI", "gpt-6.1-sol"), "GPT-6.1 Sol")
        assert.equal(normalizeModelLabel("OpenAI", "gpt-6-astra"), "GPT-6 Astra")
        assert.equal(normalizeModelLabel("OpenAI", "GPT-5.6 Terra"), "GPT-5.6 Terra")
        assert.equal(normalizeModelLabel("TypeSafe", "Jev"), "Jev")
    })

    it("提供元をまとめ、格付けの高い順・新しい版が上に並ぶ", () => {
        const price = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 }
        const row = (provider: string, label: string) => ({ id: label, label, provider, family: "gpt" as const, price })
        const sorted = sortModelsForDisplay([
            row("OpenAI", "GPT-5.6 Luna"),
            row("TypeSafe", "Jev"),
            row("Anthropic", "Haiku 4.5"),
            row("OpenAI", "GPT-6 Sol"),
            row("Anthropic", "Opus 5"),
            row("OpenAI", "GPT-6.1 Sol"),
            row("Anthropic", "Opus 5.5"),
            row("OpenAI", "GPT-6 Astra"),
            row("Anthropic", "Fable 5.1"),
        ]).map((info) => info.label)
        assert.deepEqual(sorted, ["Fable 5.1", "Opus 5.5", "Opus 5", "Haiku 4.5", "GPT-6 Astra", "GPT-6.1 Sol", "GPT-6 Sol", "GPT-5.6 Luna", "Jev"])
    })
})
