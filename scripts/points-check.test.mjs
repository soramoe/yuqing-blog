// 签到发放规则的回归测试：node --test scripts/points-check.test.mjs
// 只测纯函数（computeCheckinAward / checkinBonuses / clamp* / randomInt），
// 不碰 D1 与 R2，所以跑起来不需要 wrangler。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CHECKIN_AWARD_HARD_CAP,
  checkinBonuses,
  clampAwardField,
  clampCheckinRange,
  computeCheckinAward,
  randomInt,
} from "../src/lib/points.ts";

const setting = (over = {}) => ({
  checkinMin: 10,
  checkinMax: 20,
  bonusSaturday: 50,
  bonusSunday: 30,
  bonusHoliday: 100,
  updatedAt: 0,
  ...over,
});

// 2026-12-01 是周二；03 周四、05 周六、06 周日
const THU = "2026-12-03";
const SAT = "2026-12-05";
const SUN = "2026-12-06";

const fixed = (value) => () => value;

test("工作日、没有日历记录：只发基础分", () => {
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: THU,
    entry: null,
    randomInt: fixed(15),
  });
  assert.deepEqual(award, {
    base: 15,
    weekend: 0,
    holiday: 0,
    total: 15,
    label: "",
  });
});

test("周六给周六加成，周日给周日加成", () => {
  const sat = computeCheckinAward({
    setting: setting(),
    dateKey: SAT,
    entry: null,
    randomInt: fixed(10),
  });
  assert.equal(sat.weekend, 50);
  assert.equal(sat.total, 60);

  const sun = computeCheckinAward({
    setting: setting(),
    dateKey: SUN,
    entry: null,
    randomInt: fixed(10),
  });
  assert.equal(sun.weekend, 30);
  assert.equal(sun.total, 40);
});

test("节日（工作日）只给节日加成", () => {
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: THU,
    entry: { kind: "holiday", label: "某节", bonusOverride: null },
    randomInt: fixed(10),
  });
  assert.equal(award.weekend, 0);
  assert.equal(award.holiday, 100);
  assert.equal(award.total, 110);
  assert.equal(award.label, "某节");
});

test("节日撞周六：周末与节日叠加", () => {
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: SAT,
    entry: { kind: "holiday", label: "春节", bonusOverride: null },
    randomInt: fixed(10),
  });
  assert.equal(award.weekend, 50);
  assert.equal(award.holiday, 100);
  assert.equal(award.total, 160);
});

test("节日撞周日：同样叠加", () => {
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: SUN,
    entry: { kind: "holiday", label: "国庆", bonusOverride: 200 },
    randomInt: fixed(10),
  });
  assert.equal(award.weekend, 30);
  assert.equal(award.holiday, 200, "单日覆盖优先于全局");
  assert.equal(award.total, 240);
});

test("调休上班的周六：不给周末加成", () => {
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: SAT,
    entry: { kind: "workday", label: "调休上班", bonusOverride: null },
    randomInt: fixed(10),
  });
  assert.equal(award.weekend, 0);
  assert.equal(award.holiday, 0);
  assert.equal(award.total, 10);
  assert.equal(award.label, "调休上班");
});

test("下限等于上限时恒定发放", () => {
  const award = computeCheckinAward({
    setting: setting({ checkinMin: 7, checkinMax: 7 }),
    dateKey: THU,
    entry: null,
    randomInt: () => 7,
  });
  assert.equal(award.base, 7);
  assert.equal(award.total, 7);
});

test("区间反了自动交换，负数夹到 0", () => {
  assert.deepEqual(clampCheckinRange(99, 5), { min: 5, max: 99 });
  assert.equal(clampAwardField(-10), 0);
  assert.equal(clampAwardField("abc", 3), 3);
  assert.equal(clampAwardField(999999999), 100000);
});

test("随机值 + 加成超过硬上限时被夹住", () => {
  const award = computeCheckinAward({
    setting: setting({
      checkinMin: 100000,
      checkinMax: 100000,
      bonusSaturday: 100000,
      bonusHoliday: 100000,
    }),
    dateKey: SAT,
    entry: { kind: "holiday", label: "", bonusOverride: 100000 },
    randomInt: fixed(100000),
  });
  // 三项各 10 万正好顶到上限
  assert.equal(award.total, CHECKIN_AWARD_HARD_CAP);
  assert.equal(CHECKIN_AWARD_HARD_CAP, 300000);
});

test("checkinBonuses 与 computeCheckinAward 用同一套判定", () => {
  const entry = { kind: "holiday", label: "中秋", bonusOverride: null };
  const bonuses = checkinBonuses(setting(), SAT, entry);
  const award = computeCheckinAward({
    setting: setting(),
    dateKey: SAT,
    entry,
    randomInt: fixed(10),
  });
  assert.equal(bonuses.weekend, award.weekend);
  assert.equal(bonuses.holiday, award.holiday);
  assert.equal(bonuses.total, award.weekend + award.holiday);
});

test("randomInt 落在闭区间内且能取到两端", () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const value = randomInt(1, 5);
    assert.ok(value >= 1 && value <= 5, `越界: ${value}`);
    seen.add(value);
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.equal(randomInt(4, 4), 4);
  assert.equal(randomInt(5, 1) >= 1 && randomInt(5, 1) <= 5, true);
});
