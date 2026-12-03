import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const pageSource = fs.readFileSync("app/page.tsx", "utf8");
const catalogSource = fs.readFileSync("app/event-catalog.ts", "utf8");
const parsed = ts.createSourceFile("page.tsx", pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const home = parsed.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "Home");
assert(home, "Home component is missing");

function compile(source, dependencies) {
  const cjsModule = { exports: {} };
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(output, {
    module: cjsModule,
    exports: cjsModule.exports,
    Math,
    require: (name) => {
      assert(name in dependencies, `Unexpected import ${name}`);
      return dependencies[name];
    },
  });
  return cjsModule.exports;
}

const catalog = compile(catalogSource, {});
const moduleSource = `${pageSource.slice(0, home.getStart(parsed))}
export { brokerCatalog, eventTargetsForEvent, createMarketIntel, makeGame, marketScopeCategories, marketScopeLabel, lifeChoicesForEvent };`;
const gameApi = compile(moduleSource, {
  "./event-catalog": catalog,
  "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
});

const eventFor = (topic, lensIndex = 0) => {
  const event = catalog.events.find((item) => item.topic === topic && item.lensIndex === lensIndex);
  assert(event, `Missing event ${topic}`);
  return event;
};
const key = (target) => `${target.category}:${target.name}`;

test("only audited system-wide topics carry a market scope", () => {
  assert.equal(eventFor("台股兩萬點").marketScope, "taiwan");
  assert.equal(eventFor("聯準會預防性降息").marketScope, "us");
  assert.equal(eventFor("全球熔斷").marketScope, "global");
  assert.equal(eventFor("晶片荒").marketScope, undefined);
  assert.equal(eventFor("科技股年底重挫").marketScope, undefined);
  assert.equal(eventFor("聯準會升息後按兵不動", 3).marketScope, "us");
  assert.equal(catalog.events.filter((event) => event.marketScope).length, 73);
});

test("ten current-news cards keep their approved directions, targets, angles and choice effects", () => {
  const approved = [
    ["美股代幣化試行", 2, "bullish", "橘貓幣", "川幣", 63000, -3, "獲利截圖跑得比查證快。"],
    ["私募信貸流動性", 1, "bearish", "大摩", "00午靈", 24000, -1, "市場開始重新評估金融機構的融資風險。"],
    ["2奈米量產營收", 1, "bullish", "護國神積", "皮衣算力", 28000, -2, "新增產能能不能順利交貨。"],
    ["聯準會升息後按兵不動", 3, "bearish", "水龍頭成長股", "皮衣算力", 24000, -1, "繼續用偏高的成本算帳。"],
    ["海運運價與載貨量背離", 3, "bullish", "貨櫃三雄聯盟", "00九八2欸", 24000, -1, "仍讓海運業務獲利走高。"],
    ["皮衣算力獨立調查", 1, "bearish", "皮衣算力", "老AI解套聯盟", 28000, -2, "公司要花多久才能交代清楚。"],
    ["日本手機直連低軌衛星", 1, "bullish", "低鬼衛星", "大摩", 28000, -2, "還得等測試和部署。"],
    ["川幣週末抵押風險", 0, "bearish", "川幣", "橘貓幣", 36000, -2, "抵押部位的狀況還在查。"],
    ["皮衣創辦人卸任", 0, "bearish", "皮衣算力", "老AI解套聯盟", 28000, -2, "都在等臨時團隊確認接下來怎麼走。"],
    ["皮衣創辦人復任", 2, "bullish", "皮衣算力", "老AI解套聯盟", 49000, -3, "獨立調查仍會繼續。"],
  ];
  assert.equal(catalog.EVENT_COUNT, 290);
  assert.equal(new Set(catalog.events.map((event) => event.id)).size, 290);
  approved.forEach(([topic, lens, direction, primary, linked, cash, knowledge, ending], index) => {
    const event = eventFor(topic, lens);
    assert.equal(event.id, `event-${70 + index}-${lens}`);
    assert.equal(catalog.events.filter((card) => card.topic === topic).length, 1);
    assert.equal(event.marketDirection, direction);
    assert.equal(event.marketScope, index === 3 ? "us" : undefined);
    assert(event.body.endsWith(ending), `Incomplete copy for ${topic}`);
    const targets = gameApi.eventTargetsForEvent(event);
    assert.equal(targets.find((target) => target.role === "primary")?.name, primary);
    assert.equal(targets.find((target) => target.role === "linked")?.name, linked);
    const choices = gameApi.lifeChoicesForEvent(event);
    assert.match(choices[0].desc, /NT\$ 1,000/);
    assert.equal(choices[1].intelEffects.health, index === 3 ? 2 : 1);
    assert.equal(choices[2].intelEffects.cash, cash);
    assert.equal(choices[2].intelEffects.knowledge, knowledge);
    assert.equal(event.lensEffect.primaryDurationBonusMonths, lens === 1 ? 3 : 0);
  });
});

test("nine-year seeded decks are stable and draw current-news cards without repeating topics", () => {
  const drawn = new Set();
  for (let seed = 0; seed < 24; seed += 1) {
    const deck = catalog.buildLifeEventDeck(seed, 9);
    assert.equal(deck.length, 72);
    assert.equal(new Set(deck.map((event) => event.topicId)).size, 72);
    assert.deepEqual(deck.map((event) => event.id), catalog.buildLifeEventDeck(seed, 9).map((event) => event.id));
    for (const event of deck) drawn.add(event.id);
  }
  assert(catalog.events.slice(280).every((event) => drawn.has(event.id)));
});

test("Taiwan and US market events reach every listed stock in that market", () => {
  for (const [topic, category] of [["台股兩萬點", "台股"], ["聯準會預防性降息", "美股"]]) {
    const event = eventFor(topic);
    const targets = gameApi.eventTargetsForEvent(event);
    const scopedAssets = gameApi.brokerCatalog.filter((asset) => asset.category === category);
    for (const asset of scopedAssets) assert(targets.some((target) => key(target) === key(asset)), `${topic} did not reach ${key(asset)}`);
    assert(targets.filter((target) => target.role === "market").every((target) => target.category === category));
  }
});

test("global events reach both Taiwan and US stocks without duplicate signals", () => {
  const targets = gameApi.eventTargetsForEvent(eventFor("全球熔斷"));
  const scopedAssets = gameApi.brokerCatalog.filter((asset) => ["台股", "美股"].includes(asset.category));
  for (const asset of scopedAssets) assert(targets.some((target) => key(target) === key(asset)), `Global event did not reach ${key(asset)}`);
  assert.equal(new Set(targets.map(key)).size, targets.length);
});

test("company or industry events still use only primary and linked targets", () => {
  for (const topic of ["晶片荒", "科技股年底重挫"]) {
    const targets = gameApi.eventTargetsForEvent(eventFor(topic));
    assert.deepEqual(Array.from(targets, (target) => target.role), ["primary", "linked"]);
  }
  const techSelloffTargets = gameApi.eventTargetsForEvent(eventFor("科技股年底重挫"));
  assert.deepEqual(Array.from(techSelloffTargets, (target) => target.name), ["水龍頭成長股", "皮衣算力"]);
});

test("market spillover is weaker than linked and primary signals and lasts one quarter", () => {
  const event = eventFor("全球熔斷", 2);
  const targets = gameApi.eventTargetsForEvent(event);
  const game = gameApi.makeGame("", "SCOPE-QA");
  const intels = targets.map((target, index) => gameApi.createMarketIntel(game, event, "research", target, index));
  const primary = intels.find((intel) => intel.signal.role === "primary");
  const linked = intels.find((intel) => intel.signal.role === "linked");
  const market = intels.filter((intel) => intel.signal.role === "market");
  assert(primary && linked && market.length > 0);
  assert(primary.signal.strength > linked.signal.strength);
  for (const intel of market) {
    assert.equal(intel.signal.totalMonths, 3);
    assert.equal(intel.signal.remainingMonths, 3);
    assert.equal(intel.record.readDirection, null);
    assert.equal(intel.signal.direction, primary.signal.direction);
    assert(intel.signal.strength >= .05 * event.lensEffect.signalStrengthMultiplier);
    assert(intel.signal.strength <= .08 * event.lensEffect.signalStrengthMultiplier);
    assert(intel.signal.strength < primary.signal.strength);
  }
});
