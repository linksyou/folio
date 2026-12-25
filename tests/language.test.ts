import assert from "node:assert/strict";
import { test } from "node:test";
import { isAlreadyTargetLanguage } from "../src/extension/page/language.js";

test("simplified Chinese prose is skipped even with Latin names and unlisted characters", () => {
  for (const text of [
    "这是一个非常长的中文句子，用来测试跳过逻辑是否正常。",
    "我们使用 GitHub 来管理代码，并且每天都在更新。",
    "这个页面介绍了如何安装和使用 Folio 扩展程序。",
    "请点击保存按钮，然后刷新页面查看效果。",
    "今天天气很好。",
    "关于我们",
    "用户协议与隐私政策",
  ]) assert.equal(isAlreadyTargetLanguage(text, "zh-CN"), true, text);
});

test("traditional Chinese is translated into simplified and the reverse", () => {
  for (const text of [
    "這是一個繁體中文句子，用來測試是否會誤判。",
    "我們使用 GitHub 來管理程式碼，並且每天都會更新。",
    "繁體中文的段落不應該被當成簡體中文跳過。",
  ]) {
    assert.equal(isAlreadyTargetLanguage(text, "zh-CN"), false, text);
    assert.equal(isAlreadyTargetLanguage(text, "zh-TW"), true, text);
  }
  assert.equal(isAlreadyTargetLanguage("我们使用 GitHub 来管理代码，并且每天都在更新。", "zh-TW"), false);
  assert.equal(isAlreadyTargetLanguage("繁體字", "zh-CN"), false);
});

test("a quoted traditional word does not hide simplified prose", () => {
  assert.equal(isAlreadyTargetLanguage("这是一段中文，里面包含一个繁體字：臺灣。", "zh-CN"), true);
});

test("Japanese, Korean, English and short fragments are not skipped as Chinese", () => {
  assert.equal(isAlreadyTargetLanguage("今天はとても良い天気ですね。", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("今日はいい天気です", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("오늘 날씨가 정말 좋네요", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("This is an English paragraph that should be translated.", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("OK", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("Cancel 取消", "zh-CN"), false);
  assert.equal(isAlreadyTargetLanguage("的", "zh-CN"), false);
});

test("page language hints override script guesses", () => {
  assert.equal(isAlreadyTargetLanguage("我们使用 GitHub 来管理代码，并且每天都在更新。", "zh-CN", "en"), true);
  assert.equal(isAlreadyTargetLanguage("今天はとても良い天気ですね。", "zh-CN", "zh"), false);
  assert.equal(isAlreadyTargetLanguage("這是繁體中文。", "zh-CN", "zh"), false);
});
