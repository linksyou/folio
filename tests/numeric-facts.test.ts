import assert from "node:assert/strict";
import { test } from "node:test";
import { preservesNumericFacts as valid } from "../src/host/numeric-facts.js";

test("check both ends of ranges with a shared percent sign, including signed values",()=>{
  for (const [source, result] of [
    ["A 2–5% change.","涨幅为 2% 至 5%。"],
    ["Hold at 2%-5%.","保持在 2–5%。"],
    ["Growth: −3 to −1 percent.","增长为 -3% 至 -1%。"],
    ["Occupancy was 86 ~ 90%.","入住率为 86％—90％。"],
    ["Error: 1,5 bis 3 Prozent.","误差为 1.5% 到 3%。"],
    ["1,5 à 3 pour cent","1.5%–3%"],
    ["0.5%–1%","0.5 至 1%"],
  ]) assert(valid(source,result),source);
  for (const [source, result] of [
    ["A 2–5% change.","涨幅为 4–5%。"],
    ["Growth: −3 to −1 percent.","增长为 3% 至 −1%。"],
    ["Up 3%, down 2-7%.","上升 3%，下降 7%。"],
    ["20–20%","20%"],
  ]) assert(!valid(source,result),source);
});

test("compare decimal, written and repeated percentages without double counting one value",()=>{
  for (const [source,result] of [
    ["Costs .5%.","成本为 0.5％。"],
    ["Costs .5%.","成本为百分之零点五。"],
    ["Up 12.5 percent.","上涨百分之十二点五。"],
    ["负百分之三点二", "−3.2%"],
    ["25% & 50%", "一半与四分之一"],
    ["50%，其余 50%","half, then 50 percent"],
    ["Reserve 1,000.25%","预留 1000.25%"],
    ["2.000,5 Prozent","2000.5%"],
  ]) assert(valid(source,result),source);
  for (const [source,result] of [
    ["Growth: .5%","增长 5%"],
    ["+5%","负百分之五"],
    ["下降百分之三十。","Dropped by 3 percent."],
    ["5% and 5%","百分之五"],
    ["50%","50% 与百分之四十"],
  ]) assert(!valid(source,result),source);
});

test("unrelated numbers, a calendar date or prose do not create a second percentage",()=>{
  assert(valid("Assigned 3 servers. 50% active.","活跃的占所分配的三台服务器的一半。"));
  assert(valid("2018-05-11: processing 20%","正在处理 20%（2018 年 5 月 11 日）"));
  assert(valid("Range 2 to 3 days, 18% missed.","有 18% 错过 2 到 3 天的时间窗。"));
  assert(valid("One half","半数"));
  assert(valid("Use 5%, 10%, 15%.","依次为 5%，10%，15%。"));
  assert(valid("Discount: 5%.","本次优惠，5%。"));
  assert(valid("50% to 70%.","百分之五十至百分之七十。"));
  assert(!valid("Use 5%, 10%, 15%.","依次为 5%，0.1%，15%。"));
});

test("keep the sign across decimal percentages, ranges and negative fractions", () => {
  for (const [source, result] of [
    ["−12.5 %", "负12.5％"],
    ["- 6 percent", "負百分之六"],
    ["−0.75% to +1.5%", "负0.75% 至 1.5%"],
    ["-25%", "负四分之一"],
    ["-50%", "−1/2"],
    ["负 3%", "−3%"],
    ["百分之负七", "−7%"],
  ]) assert(valid(source, result), source + " → " + result);
  for (const [source, result] of [
    ["12.5%", "负12.5％"],
    ["+3%", "負 3%"],
    ["− 8%", "8%"],
    ["50%", "负一半"],
    ["25%", "−1/4"],
    ["百分之负七", "7%"],
    ["-75% to -25%", "负75% 至 25%"],
  ]) assert(!valid(source, result), source + " → " + result);
});

test("accept typographic fractions without mistaking parts of full dates for percentages", () => {
  assert(valid("50%", "½"));
  assert(valid("−25%", "−¼"));
  assert(valid("75%", "¾"));
  assert(valid("50%", "la moitié."));
  assert(!valid("50%", "1/2/2026"));
  assert(!valid("25%", "2026/1/4"));
  assert(!valid("25%", "11/4"));
});

test("distinguish a word-joining hyphen from a stand-alone sign or mathematical minus", () => {
  for (const dash of ["-", "‐", "‑"]) {
    assert(valid("A near" + dash + "80% response rate", "应答率接近 80%。"));
    assert(valid("The mid" + dash + "30% range", "约百分之三十。"));
    assert(!valid("A near" + dash + "80% response rate", "应答率接近 8%。"));
  }
  for (const signed of ["Rate -8%", "Rate: -8%", "rate−8%", "同比-8%", "x-8%", "EPS-8%"]) {
    assert(valid(signed, "负8%"));
    assert(!valid(signed, "8%"));
  }
});

test("written and numeric percentages can share a passage and change notation", () => {
  const mix = "Fees were seven percent at the port and 17% at the station.";
  assert(valid(mix, "车站收 17%，港口收百分之七。"));
  assert(valid("55% or 8%", "Eight per cent or fifty-five percent"));
  assert(valid("Twenty to twenty-four percent", "20% 到 24%"));
  assert(valid("The survey found ninety six percent.", "调查中占 96%。"));
  assert(valid("one hundred and twelve percent", "百分之一百一十二"));
  assert(valid("Decline: minus four point two five percent", "降低了 −4.25%。"));
  assert(valid("Fifty percent of the tickets", "半数票"));
  assert(!valid(mix, "车站收 17%，港口收百分之九。"));
  assert(!valid("negative fifteen percent", "上涨了15%。"));
  assert(!valid("minus 1.2 percent", "1.2%"));
  assert(valid("−2.5%", "negative 2.5 per cent"));
  assert(valid("5% discount", "a five-percent discount"));
  assert(valid("0.5%", "half a percent"));
  assert(!valid("half a percent", "50%"));
  assert(valid("one and a half percent", "1.5%"));
  assert(!valid("eleven and a half percent", "0.5%"));
  assert(valid("1.5% down", "one-and-a-half-percent decline"));
  assert(valid("minus 5 percent to negative 2 percent", "−5% 至 −2%"));
  assert(!valid("One hundred and twelve percent", "12%"));
  assert(!valid("Eighty-eight percent", "8%"));
  assert(!valid("Two point zero seven percent", "2.7%"));
});

test("a percentage unit is required and unrelated words are not numbers", () => {
  assert(valid("Six entries, 18% left.", "剩 18%。"));
  assert(valid("A dozen people. 25% left.", "四分之一的人已离开。"));
  assert(valid("Twenty percentile points, 18% left.", "剩余 18%。"));
  assert(valid("An eighteen-year-old, 14 percent left", "还剩 14%。"));
  assert(valid("The file was a standalone percent sign, 4% loaded.", "进度 4%。"));
  assert(!valid("30 percent", "三十分钟后，错误率变成了 3%。"));
});
