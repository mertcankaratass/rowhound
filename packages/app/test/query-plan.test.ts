import { describe, expect, test } from "bun:test"
import { parsePostgresQueryPlan } from "../src/query-plan.ts"

describe("parsePostgresQueryPlan (#27)", () => {
  test("parses EXPLAIN (ANALYZE, FORMAT JSON) into a tree with self-time and slowest-node highlighting", () => {
    const raw = [
      {
        Plan: {
          "Node Type": "Hash Join",
          "Startup Cost": 10.5,
          "Total Cost": 125.0,
          "Plan Rows": 500,
          "Actual Startup Time": 2.0,
          "Actual Total Time": 40.0,
          "Actual Rows": 480,
          "Actual Loops": 1,
          Plans: [
            {
              "Node Type": "Seq Scan",
              "Relation Name": "orders",
              Alias: "o",
              "Startup Cost": 0.0,
              "Total Cost": 90.0,
              "Plan Rows": 5000,
              "Actual Startup Time": 0.1,
              "Actual Total Time": 30.0,
              "Actual Rows": 5000,
              "Actual Loops": 1,
            },
            {
              "Node Type": "Hash",
              "Startup Cost": 8.0,
              "Total Cost": 8.0,
              "Plan Rows": 100,
              "Actual Startup Time": 4.0,
              "Actual Total Time": 4.0,
              "Actual Rows": 100,
              "Actual Loops": 1,
              Plans: [
                {
                  "Node Type": "Index Scan",
                  "Relation Name": "users",
                  Alias: "u",
                  "Startup Cost": 0.1,
                  "Total Cost": 8.0,
                  "Plan Rows": 100,
                  "Actual Startup Time": 0.05,
                  "Actual Total Time": 3.0,
                  "Actual Rows": 100,
                  "Actual Loops": 1,
                },
              ],
            },
          ],
        },
        "Planning Time": 0.45,
        "Execution Time": 40.8,
      },
    ]

    const plan = parsePostgresQueryPlan(raw)
    expect(plan.analyzed).toBe(true)
    expect(plan.planningTimeMs).toBe(0.45)
    expect(plan.executionTimeMs).toBe(40.8)

    expect(plan.root.nodeType).toBe("Hash Join")
    expect(plan.root.totalCost).toBe(125.0)
    expect(plan.root.selfTimeMs).toBeCloseTo(6.0, 5) // 40 - (30 + 4)
    expect(plan.root.isSlowest).toBe(false)

    const seqScan = plan.root.children[0]!
    expect(seqScan.nodeType).toBe("Seq Scan")
    expect(seqScan.relationName).toBe("orders")
    expect(seqScan.selfTimeMs).toBeCloseTo(30.0, 5)
    expect(seqScan.isSlowest).toBe(true)

    const hash = plan.root.children[1]!
    expect(hash.selfTimeMs).toBeCloseTo(1.0, 5) // 4 - 3
    expect(hash.children[0]?.nodeType).toBe("Index Scan")
    expect(hash.children[0]?.selfTimeMs).toBeCloseTo(3.0, 5)
  })

  test("handles non-ANALYZE EXPLAIN (FORMAT JSON) by highlighting highest-cost node", () => {
    const raw = [
      {
        Plan: {
          "Node Type": "Sort",
          "Startup Cost": 50.0,
          "Total Cost": 60.0,
          "Plan Rows": 100,
          Plans: [
            {
              "Node Type": "Seq Scan",
              "Relation Name": "events",
              "Startup Cost": 0.0,
              "Total Cost": 45.0,
              "Plan Rows": 100,
            },
          ],
        },
      },
    ]

    const plan = parsePostgresQueryPlan(raw)
    expect(plan.analyzed).toBe(false)
    expect(plan.root.selfTimeMs).toBeNull()
    // Sort self cost = 60 - 45 = 15; Seq Scan self cost = 45 -> Seq Scan is slowest/costliest
    expect(plan.root.isSlowest).toBe(false)
    expect(plan.root.children[0]?.isSlowest).toBe(true)
  })
})
