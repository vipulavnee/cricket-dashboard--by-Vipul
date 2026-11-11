const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
let now = Date.parse("2026-11-11T16:00:00Z");
class AuditDate extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}
const source = fs.readFileSync(path.join(root, "server-cricket.js"), "utf8");
const server = vm.createContext({ require, __dirname: root, process, console, URL, Date: AuditDate });
vm.runInContext(source.slice(0, source.lastIndexOf("app.listen(")), server);
const html = fs.readFileSync(path.join(root, "public/cricket-dashboard.html"), "utf8");
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join("\n");
const dashboard = vm.createContext({ console, Date: AuditDate });
vm.runInContext(script.slice(0, script.lastIndexOf("try{")), dashboard);
const evaluate = (context, code) => vm.runInContext(code, context);
const plain = value => JSON.parse(JSON.stringify(value));
const config = { teamId: "6", teamName: "India", category: "Indian Men" };
const board = (events, teamId = "6") => `<script>window.__INITIAL_STATE__ = ${JSON.stringify({
  news: { status: "Pakistan won by 99 runs" },
  scoreboard: { meta: { canonical: `/cricket/scores/team/${teamId}/india` }, leagues: [{ name: "India in New Zealand 2026-27", events }] }
})}; window.otherMatch = {status: "India won by 999 runs"};</script>`;
const event = (id, date, note, info, homeScore = "", awayScore = "") => ({
  gameId: id, date, gameState: "final", note, info,
  gameUrl: `/cricket/series/24469/game/${id}/new-zealand-vs-india`,
  teams: { teamsOrder: ["home", "away"],
    home: { id: "5", name: "New Zealand", runDetails: homeScore, overDetails: "(41/47 ov)" },
    away: { id: "6", name: "India", runDetails: awayScore, overDetails: "(26 ov, target 110)" }
  }
});
const abandonedEvent = event("1539439", "2026-11-10T02:00Z", "No result (abandoned with a toss)", "3rd ODI, (D/N) at Hamilton, Nov 10 2026");
const dlsEvent = event("1539438", "2026-11-07T02:00Z", "India won by 4 runs (DLS)", "2nd ODI, (D/N) at Wellington, Nov 7 2026", "134", "113/7");
function parse(events, overrides = {}) {
  server.pageHtml = board(events, overrides.teamId || "6");
  server.config = { ...config, ...overrides };
  return plain(evaluate(server, "parseEspnResults(pageHtml, config)"));
}

async function main() {
  const facts = parse([abandonedEvent, dlsEvent]);
  assert.equal(facts.length, 2);
  const abandoned = facts.find(match => match.espnMatchId === "1539439");
  assert.equal(abandoned.state, "Finished");
  assert.equal(abandoned.status, "No result (abandoned with a toss)");
  assert.equal(abandoned.startISO, "2026-11-10T02:00:00.000Z");
  assert.equal(abandoned.scores.length, 0);
  assert.equal(abandoned.verification.provider, "ESPN Cricket");
  const dls = facts.find(match => match.espnMatchId === "1539438");
  assert.equal(dls.status, "India won by 4 runs (DLS)");
  assert.equal(dls.scores[0].score, "134");
  assert.equal(dls.scores[1].score, "113/7");
  assert.equal(parse([{ ...abandonedEvent, note: "Complete" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, note: "Rain delay - match might be abandoned" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, gameState: "in" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, date: "2026-12-10T02:00Z" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, gameUrl: "https://example.com/game/1539439/other" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, gameUrl: "https://[invalid" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, note: "India won by 4 runs. New Zealand won by 5 wickets" }]).length, 0);
  assert.equal(parse([{ ...abandonedEvent, info: "Tour Match", gameUrl: "/cricket/series/24469/game/1539439/tour-match" }]).length, 0);
  const wrongTeam = plain(abandonedEvent);
  wrongTeam.teams.home.name = "England";
  assert.equal(parse([wrongTeam]).length, 0);
  server.pageHtml = board([abandonedEvent], "1812");
  server.config = config;
  assert.throws(() => evaluate(server, "parseEspnResults(pageHtml, config)"), /requested team's/);

  const partial = parse([{ ...abandonedEvent, teams: { ...abandonedEvent.teams,
    home: { ...abandonedEvent.teams.home, runDetails: "200/8", overDetails: "(40/40 ov)" },
    away: { ...abandonedEvent.teams.away, runDetails: "70/1", overDetails: "(15/40 ov)" }
  } }])[0];
  assert.equal(partial.scores.length, 2);
  assert.equal(partial.status, abandoned.status);
  dashboard.partial = partial;
  assert.equal(evaluate(dashboard, "winPredictor(partial)[0]"), "No result");
  dashboard.dls = dls;
  assert.equal(evaluate(dashboard, "winPredictor(dls)[0]"), "IND 100%");

  const olderWin = { ...dls, id: "older-win" };
  const wrongWin = { ...abandoned, id: "cb-latest", source: "Cricbuzz", verification: undefined,
    status: "India won by 130 runs", scores: partial.scores, playerOfMatch: "Wrong player" };
  const staleLive = { ...wrongWin, state: "Live", status: "India need 131 runs" };
  server.matches = [olderWin, wrongWin, staleLive];
  server.verification = { matches: [abandoned], checks: [] };
  const reconciled = plain(evaluate(server, "dedupeDashboardMatches(crossCheckEspnResults(matches, verification))"));
  assert.equal(reconciled.length, 2);
  const checked = reconciled.find(match => match.espnMatchId === "1539439");
  assert.equal(checked.id, "cb-latest");
  assert.equal(checked.status, abandoned.status);
  assert.equal(checked.scores.length, 0);
  assert.equal(checked.playerOfMatch, "");
  assert.equal(checked.verification.agreement, false);
  server.fact = abandoned;
  server.identity = wrongWin;
  assert.equal(evaluate(server, "matchesEspnIdentity(identity, fact)"), true);
  for (const change of [{ teams: ["India", "England"] }, { matchFormat: "T20I" }, { startISO: "2026-10-10T02:00:00Z" }, { espnMatchId: "1539438" }]) {
    server.identity = { ...wrongWin, ...change };
    assert.equal(evaluate(server, "matchesEspnIdentity(identity, fact)"), false);
  }

  dashboard.matches = reconciled;
  evaluate(dashboard, "activeCompetition='Indian Men'; allMatches=withLocalSchedule(matches); activeFilter='All'; selectedMatchId='older-win'; userSelected=false");
  assert.equal(evaluate(dashboard, "getPrimaryMatch().id"), "cb-latest");
  assert.equal(evaluate(dashboard, "winPredictor(getPrimaryMatch())[0]"), "No result");
  assert.equal(evaluate(dashboard, "getDisplayMatches()[0].id"), "cb-latest");
  dashboard.inningsBreakAbandonment = { ...partial, status: "Match abandoned during innings break" };
  assert.equal(evaluate(dashboard, "winPredictor(inningsBreakAbandonment)[0]"), "No result");
  dashboard.draw = { ...partial, status: "Match drawn", matchFormat: "TEST" };
  assert.equal(evaluate(dashboard, "winPredictor(draw)[0]"), "Draw");
  dashboard.cancelled = { ...partial, status: "Match cancelled" };
  assert.equal(evaluate(dashboard, "winPredictor(cancelled)[0]"), "No result");
  dashboard.tied = { ...partial, status: "Match tied" };
  assert.equal(evaluate(dashboard, "winPredictor(tied)[0]"), "Tie");
  assert.notEqual(evaluate(server, "resultSignature('India won by 4 runs', ['India','New Zealand'])"), evaluate(server, "resultSignature('India won by 4 wickets', ['India','New Zealand'])"));

  const pending = { ...wrongWin, id: "unconfirmed", verification: undefined, resultPending: true,
    source: "Local schedule pending result", state: "Unknown", status: "Score/result awaiting verification" };
  dashboard.matches = [olderWin, pending];
  evaluate(dashboard, "allMatches=withLocalSchedule(matches); selectedMatchId='older-win'; userSelected=false");
  assert.equal(evaluate(dashboard, "getPrimaryMatch().id"), "unconfirmed");
  assert.ok(!evaluate(dashboard, "winPredictor(getPrimaryMatch())[0]").includes("100%"));
  assert.equal(evaluate(dashboard, "getTournamentMatches().filter(m=>stateOf(m)==='Finished').some(m=>m.id==='unconfirmed')"), false);
  assert.equal(evaluate(dashboard, "scheduleState({startISO:'2026-11-10T02:00Z',matchNo:'3rd ODI'})"), "Unknown");
  assert.equal(evaluate(server, "scheduledFixtureState({startISO:'2026-11-10T02:00Z',matchNo:'3rd ODI'})"), "Unknown");
  assert.deepEqual(plain(evaluate(server, "espnVerificationMonths(Date.parse('2027-01-01T00:00Z'))")), ["202701", "202612"]);

  let requests = 0;
  server.fetchEspnResultsPage = async url => {
    requests += 1;
    return board(url.includes("/team/6/") ? [abandonedEvent, dlsEvent] : [], url.includes("/team/6/") ? "6" : "1812");
  };
  const first = await evaluate(server, "Promise.all([getEspnIndiaResults(),getEspnIndiaResults()])");
  assert.equal(requests, 4);
  assert.ok(first[0].checks.every(check => check.status === "available"));
  await evaluate(server, "getEspnIndiaResults()");
  assert.equal(requests, 4);
  now += 121000;
  server.fetchEspnResultsPage = async () => { throw new Error("Source unavailable"); };
  const cached = await evaluate(server, "getEspnIndiaResults()");
  assert.ok(cached.checks.every(check => check.status === "unavailable"));
  assert.ok(cached.matches.some(match => match.espnMatchId === "1539439"));
  assert.equal(cached.matches[0].verification.checkedAt, first[0].matches[0].verification.checkedAt);

  const saved = JSON.parse(fs.readFileSync(path.join(root, 'data/espn-verified-results.json'), 'utf8')).results;
  now = Math.max(...saved.map(match => Date.parse(match.checkedAt))) + 1000;
  evaluate(server, 'espnResultCache.clear()');
  const coldOutage = await evaluate(server, 'getEspnIndiaResults()');
  assert.ok(coldOutage.checks.every(check => check.status === 'unavailable'));
  const savedAbandonment = coldOutage.matches.find(match => match.espnMatchId === '1539439');
  assert.equal(savedAbandonment.status, abandoned.status);
  assert.equal(savedAbandonment.verification.saved, true);
  assert.equal(coldOutage.matches.filter(match => match.category === 'Indian Women').length, 6);

  server.getEspnIndiaResults = async () => ({ matches: [], checks: [] });
  server.scrapeWomensT20WorldCupBase = async () => [{ id: "incomplete-result", url: "/123/ind-vs-nz-3rd-odi", slug: "ind-vs-nz-3rd-odi",
    teams: ["India", "New Zealand"], category: "Indian Men", titleText: "India vs New Zealand - Complete", stateHint: "Finished" }];
  server.fetchMatchDetail = async () => ({ result: "", structuredStatus: "Complete", detailText: "", rawText: "",
    startISO: "2026-11-10T02:00Z", matchFormat: "ODI", liveDetails: {}, scores: partial.scores });
  const aggregated = await evaluate(server, "scrapeWomensT20WorldCup()");
  const unknown = aggregated.find(match => match.id === "incomplete-result");
  assert.equal(unknown.state, "Unknown");
  assert.equal(unknown.resultPending, true);
  assert.equal(unknown.status, "Result awaiting verification");
  console.log("Passed: ESPN identity checks, abandonment recency, partial washouts, DLS, ties/draws, unverified results, caching and source outages.");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
