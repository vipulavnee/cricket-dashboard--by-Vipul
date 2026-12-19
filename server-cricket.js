const express = require("express");
const cors = require("cors");
const path = require("path");
const axios = require("axios");
const cheerio = require("cheerio");

const app = express();
const PORT = process.env.PORT || process.env.WOMENS_PORT || 3002;
const CACHE_TTL_MS = 15000;
let matchCache = { data: null, fetchedAt: 0 };
let matchFetchPromise = null;
const ESPN_RESULT_TTL_MS = 2 * 60 * 1000;
const espnResultCache = new Map();
const espnResultPromises = new Map();
const savedEspnResults = require(path.join(__dirname, "data/espn-verified-results.json")).results;

app.use(cors());
app.use(express.json());

app.use((req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, private");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  res.set("Surrogate-Control", "no-store");
  next();
});

app.use(express.static(path.join(__dirname, "public"), {
  etag: false,
  lastModified: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, private");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
}));

const WOMENS_WORLD_CUP_TEAMS = {
  ausw: "Australia Women", banw: "Bangladesh Women", engw: "England Women",
  indw: "India Women", irew: "Ireland Women", nzw: "New Zealand Women",
  nedw: "Netherlands Women", pakw: "Pakistan Women", scow: "Scotland Women",
  rsaw: "South Africa Women", slw: "Sri Lanka Women", wiw: "West Indies Women"
};
const WOMENS_TEAMS = { ...WOMENS_WORLD_CUP_TEAMS,
  zimw: "Zimbabwe Women", thaiw: "Thailand Women", hkw: "Hong Kong Women", jpnw: "Japan Women"
};

const MENS_TEAMS = {
  afg: "Afghanistan", aus: "Australia", ban: "Bangladesh", eng: "England",
  ind: "India", ire: "Ireland", nz: "New Zealand", pak: "Pakistan",
  rsa: "South Africa", sl: "Sri Lanka", wi: "West Indies", zim: "Zimbabwe"
};

const CRICKET_TEAMS = { ...WOMENS_TEAMS, ...MENS_TEAMS };
const WOMENS_CATEGORY = "Women's T20 World Cup";
const INDIA_CATEGORY = "Indian Men";
const INDIA_WOMEN_CATEGORY = "Indian Women";
const ENG_NZ_CATEGORY = "Test Championship";

// Source: https://www.cricinfo.com/team/india-6/match-schedule-fixtures-and-results (verified 2026-10-03).
// Cricinfo renders start times in Asia/Kolkata; startISO below is the UTC equivalent.
const INDIA_FUTURE_FIXTURES = [
  // West Indies tour of India, 2026-27
  { id: "espn-ind-wi-2026-odi-1", matchNo: "1st ODI", teams: ["India", "West Indies"], startISO: "2026-09-27T08:30:00.000Z", venue: "Thiruvananthapuram", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-1st-odi-1529227/live-cricket-score" },
  { id: "espn-ind-wi-2026-odi-2", matchNo: "2nd ODI", teams: ["India", "West Indies"], startISO: "2026-09-30T08:30:00.000Z", venue: "Guwahati", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-2nd-odi-1529228/live-cricket-score" },
  { id: "espn-ind-wi-2026-odi-3", matchNo: "3rd ODI", teams: ["India", "West Indies"], startISO: "2026-10-03T08:30:00.000Z", venue: "New Chandigarh", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-3rd-odi-1529229/live-cricket-score" },
  { id: "espn-ind-wi-2026-t20-1", matchNo: "1st T20I", teams: ["India", "West Indies"], startISO: "2026-10-06T13:30:00.000Z", venue: "Lucknow", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-1st-t20i-1529230/live-cricket-score" },
  { id: "espn-ind-wi-2026-t20-2", matchNo: "2nd T20I", teams: ["India", "West Indies"], startISO: "2026-10-09T13:30:00.000Z", venue: "Ranchi", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-2nd-t20i-1529231/live-cricket-score" },
  { id: "espn-ind-wi-2026-t20-3", matchNo: "3rd T20I", teams: ["India", "West Indies"], startISO: "2026-10-11T13:30:00.000Z", venue: "Indore", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-3rd-t20i-1529232/live-cricket-score" },
  { id: "espn-ind-wi-2026-t20-4", matchNo: "4th T20I", teams: ["India", "West Indies"], startISO: "2026-10-14T13:30:00.000Z", venue: "Hyderabad", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-4th-t20i-1529233/live-cricket-score" },
  { id: "espn-ind-wi-2026-t20-5", matchNo: "5th T20I", teams: ["India", "West Indies"], startISO: "2026-10-17T13:30:00.000Z", venue: "Bengaluru", url: "https://www.espncricinfo.com/series/west-indies-in-india-2026-27-1529215/india-vs-west-indies-5th-t20i-1529234/live-cricket-score" },

  // India tour of New Zealand, 2026-27
  { id: "espn-nz-ind-2026-t20-1", matchNo: "1st T20I", teams: ["New Zealand", "India"], startISO: "2026-10-22T07:00:00.000Z", venue: "Christchurch", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-1st-t20i-1539432/live-cricket-score" },
  { id: "espn-nz-ind-2026-t20-2", matchNo: "2nd T20I", teams: ["New Zealand", "India"], startISO: "2026-10-24T07:00:00.000Z", venue: "Christchurch", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-2nd-t20i-1539433/live-cricket-score" },
  { id: "espn-nz-ind-2026-t20-3", matchNo: "3rd T20I", teams: ["New Zealand", "India"], startISO: "2026-10-27T07:00:00.000Z", venue: "Wellington", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-3rd-t20i-1539434/live-cricket-score" },
  { id: "espn-nz-ind-2026-t20-4", matchNo: "4th T20I", teams: ["New Zealand", "India"], startISO: "2026-10-30T07:00:00.000Z", venue: "Auckland", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-4th-t20i-1539435/live-cricket-score" },
  { id: "espn-nz-ind-2026-t20-5", matchNo: "5th T20I", teams: ["New Zealand", "India"], startISO: "2026-11-01T07:00:00.000Z", venue: "Hamilton", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-5th-t20i-1539436/live-cricket-score" },
  { id: "espn-nz-ind-2026-odi-1", matchNo: "1st ODI", teams: ["New Zealand", "India"], startISO: "2026-11-04T02:00:00.000Z", venue: "Auckland", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-1st-odi-1539437/live-cricket-score" },
  { id: "espn-nz-ind-2026-odi-2", matchNo: "2nd ODI", teams: ["New Zealand", "India"], startISO: "2026-11-07T02:00:00.000Z", venue: "Wellington", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-2nd-odi-1539438/live-cricket-score" },
  { id: "espn-nz-ind-2026-odi-3", matchNo: "3rd ODI", teams: ["New Zealand", "India"], startISO: "2026-11-10T02:00:00.000Z", venue: "Hamilton", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-3rd-odi-1539439/live-cricket-score" },
  { id: "espn-nz-ind-2026-odi-4", matchNo: "4th ODI", teams: ["New Zealand", "India"], startISO: "2026-11-13T02:00:00.000Z", venue: "Mount Maunganui", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-4th-odi-1539440/live-cricket-score" },
  { id: "espn-nz-ind-2026-odi-5", matchNo: "5th ODI", teams: ["New Zealand", "India"], startISO: "2026-11-15T02:00:00.000Z", venue: "Mount Maunganui", url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-5th-odi-1539441/live-cricket-score" },

  // Sri Lanka tour of India, 2026-27
  { id: "espn-ind-sl-2026-odi-1", matchNo: "1st ODI", teams: ["India", "Sri Lanka"], startISO: "2026-12-13T08:30:00.000Z", venue: "Delhi", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-1st-odi-1529235/live-cricket-score" },
  { id: "espn-ind-sl-2026-odi-2", matchNo: "2nd ODI", teams: ["India", "Sri Lanka"], startISO: "2026-12-16T08:30:00.000Z", venue: "Bengaluru", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-2nd-odi-1529236/live-cricket-score" },
  { id: "espn-ind-sl-2026-odi-3", matchNo: "3rd ODI", teams: ["India", "Sri Lanka"], startISO: "2026-12-19T08:30:00.000Z", venue: "Ahmedabad", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-3rd-odi-1529237/live-cricket-score" },
  { id: "espn-ind-sl-2026-t20-1", matchNo: "1st T20I", teams: ["India", "Sri Lanka"], startISO: "2026-12-22T13:30:00.000Z", venue: "Rajkot", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-1st-t20i-1529238/live-cricket-score" },
  { id: "espn-ind-sl-2026-t20-2", matchNo: "2nd T20I", teams: ["India", "Sri Lanka"], startISO: "2026-12-24T13:30:00.000Z", venue: "Cuttack", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-2nd-t20i-1529239/live-cricket-score" },
  { id: "espn-ind-sl-2026-t20-3", matchNo: "3rd T20I", teams: ["India", "Sri Lanka"], startISO: "2026-12-27T13:30:00.000Z", venue: "Pune", url: "https://www.espncricinfo.com/series/sri-lanka-in-india-2026-27-1529220/india-vs-sri-lanka-3rd-t20i-1529240/live-cricket-score" },

  // Zimbabwe tour of India, 2026-27
  { id: "espn-ind-zim-2027-odi-1", matchNo: "1st ODI", teams: ["India", "Zimbabwe"], startISO: "2027-01-03T08:30:00.000Z", venue: "Eden Gardens", url: "https://www.espncricinfo.com/series/zimbabwe-in-india-2026-27-1529223/india-vs-zimbabwe-1st-odi-1529241/live-cricket-score" },
  { id: "espn-ind-zim-2027-odi-2", matchNo: "2nd ODI", teams: ["India", "Zimbabwe"], startISO: "2027-01-06T08:30:00.000Z", venue: "Hyderabad", url: "https://www.espncricinfo.com/series/zimbabwe-in-india-2026-27-1529223/india-vs-zimbabwe-2nd-odi-1529242/live-cricket-score" },
  { id: "espn-ind-zim-2027-odi-3", matchNo: "3rd ODI", teams: ["India", "Zimbabwe"], startISO: "2027-01-09T08:30:00.000Z", venue: "Wankhede", url: "https://www.espncricinfo.com/series/zimbabwe-in-india-2026-27-1529223/india-vs-zimbabwe-3rd-odi-1529243/live-cricket-score" },

  // Australia tour of India, 2026-27
  { id: "espn-ind-aus-2027-test-1", matchNo: "1st Test", teams: ["India", "Australia"], startISO: "2027-01-21T04:00:00.000Z", venue: "Nagpur", url: "https://www.espncricinfo.com/series/australia-in-india-2026-27-1529225/india-vs-australia-1st-test-1529244/live-cricket-score" },
  { id: "espn-ind-aus-2027-test-2", matchNo: "2nd Test", teams: ["India", "Australia"], startISO: "2027-01-29T04:00:00.000Z", venue: "Chennai", url: "https://www.espncricinfo.com/series/australia-in-india-2026-27-1529225/india-vs-australia-2nd-test-1529245/live-cricket-score" },
  { id: "espn-ind-aus-2027-test-3", matchNo: "3rd Test", teams: ["India", "Australia"], startISO: "2027-02-11T03:30:00.000Z", venue: "Guwahati", url: "https://www.espncricinfo.com/series/australia-in-india-2026-27-1529225/india-vs-australia-3rd-test-1529246/live-cricket-score" },
  { id: "espn-ind-aus-2027-test-4", matchNo: "4th Test", teams: ["India", "Australia"], startISO: "2027-02-19T04:00:00.000Z", venue: "Ranchi", url: "https://www.espncricinfo.com/series/australia-in-india-2026-27-1529225/india-vs-australia-4th-test-1529247/live-cricket-score" },
  { id: "espn-ind-aus-2027-test-5", matchNo: "5th Test", teams: ["India", "Australia"], startISO: "2027-02-27T04:00:00.000Z", venue: "Ahmedabad", url: "https://www.espncricinfo.com/series/australia-in-india-2026-27-1529225/india-vs-australia-5th-test-1529248/live-cricket-score" }
];

const INDIA_RESULT_FIXTURES = [
  {
    id: "eng-ind-2026-t20-1-result",
    matchNo: "1st T20I",
    teams: ["England", "India"],
    startISO: "2026-07-01T13:30:00.000Z",
    venue: "Riverside Ground, Chester-le-Street",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-1st-t20i-1496574/full-scorecard",
    state: "Finished",
    status: "No result",
    score: "IND 189/7 (20 ov) | ENG did not bat",
    scores: [
      { team: "IND", score: "189/7", overs: "20" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-t20-2-result",
    matchNo: "2nd T20I",
    teams: ["England", "India"],
    startISO: "2026-07-04T13:30:00.000Z",
    venue: "Old Trafford, Manchester",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-2nd-t20i-1496575/full-scorecard",
    state: "Finished",
    status: "England won by 4 wickets (with 6 balls remaining)",
    score: "IND 190/7 (20 ov) | ENG 191/6 (19 ov)",
    scores: [
      { team: "IND", score: "190/7", overs: "20" },
      { team: "ENG", score: "191/6", overs: "19" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-t20-3-result",
    matchNo: "3rd T20I",
    teams: ["England", "India"],
    startISO: "2026-07-07T13:30:00.000Z",
    venue: "Trent Bridge, Nottingham",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-3rd-t20i-1496576/full-scorecard",
    state: "Finished",
    status: "England won by 125 runs",
    score: "ENG 201/7 (20 ov) | IND 76 (11.4 ov)",
    scores: [
      { team: "ENG", score: "201/7", overs: "20" },
      { team: "IND", score: "76", overs: "11.4" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-t20-4-result",
    matchNo: "4th T20I",
    teams: ["England", "India"],
    startISO: "2026-07-09T13:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-4th-t20i-1496577/full-scorecard",
    state: "Finished",
    status: "England won by 9 wickets (with 37 balls remaining)",
    score: "IND 158/7 (20 ov) | ENG 159/1 (13.5 ov)",
    scores: [
      { team: "IND", score: "158/7", overs: "20" },
      { team: "ENG", score: "159/1", overs: "13.5" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-t20-5-result",
    matchNo: "5th T20I",
    teams: ["England", "India"],
    startISO: "2026-07-11T13:30:00.000Z",
    venue: "Rose Bowl, Southampton",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-5th-t20i-1496578/full-scorecard",
    state: "Finished",
    status: "England won by 56 runs",
    score: "ENG 257/3 (20 ov) | IND 201/8 (20 ov)",
    scores: [
      { team: "ENG", score: "257/3", overs: "20" },
      { team: "IND", score: "201/8", overs: "20" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-odi-1-result",
    matchNo: "1st ODI",
    teams: ["England", "India"],
    startISO: "2026-07-14T13:30:00.000Z",
    venue: "Edgbaston, Birmingham",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-1st-odi-1496579/full-scorecard",
    state: "Finished",
    status: "India won by 6 wickets (with 28 balls remaining)",
    score: "ENG 258 | IND 262/4 (45.2 ov)",
    scores: [
      { team: "ENG", score: "258", overs: "" },
      { team: "IND", score: "262/4", overs: "45.2" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-odi-2-result",
    matchNo: "2nd ODI",
    teams: ["England", "India"],
    startISO: "2026-07-16T13:30:00.000Z",
    venue: "Sophia Gardens, Cardiff",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-2nd-odi-1496580/full-scorecard",
    state: "Finished",
    status: "England won by 4 wickets (with 35 balls remaining)",
    score: "IND 233 | ENG 235/6 (44.1 ov)",
    scores: [
      { team: "IND", score: "233", overs: "" },
      { team: "ENG", score: "235/6", overs: "44.1" }
    ],
    playerOfMatch: ""
  },
  {
    id: "eng-ind-2026-odi-3-result",
    matchNo: "3rd ODI",
    teams: ["England", "India"],
    startISO: "2026-07-19T13:30:00.000Z",
    venue: "Lord's, London",
    url: "https://www.espncricinfo.com/series/india-in-england-2026-1496488/england-vs-india-3rd-odi-1496581/full-scorecard",
    state: "Finished",
    status: "England won by 27 runs",
    score: "ENG 387/3 (50 ov) | IND 360/7 (50 ov)",
    scores: [
      { team: "ENG", score: "387/3", overs: "50" },
      { team: "IND", score: "360/7", overs: "50" }
    ],
    playerOfMatch: ""
  },
  {
    id: "zim-ind-2026-t20-1-result",
    matchNo: "1st T20I",
    teams: ["Zimbabwe", "India"],
    startISO: "2026-07-23T12:00:00.000Z",
    venue: "Harare Sports Club, Harare",
    url: "https://www.espncricinfo.com/series/india-in-zimbabwe-2026-1530058/zimbabwe-vs-india-1st-t20i-1530060/full-scorecard",
    state: "Finished",
    status: "India won by 7 wickets (with 40 balls remaining)",
    score: "ZIM 125/7 (20 ov) | IND 126/3 (13.2 ov)",
    scores: [
      { team: "ZIM", score: "125/7", overs: "20" },
      { team: "IND", score: "126/3", overs: "13.2" }
    ],
    playerOfMatch: ""
  },
  {
    id: "zim-ind-2026-t20-2-result",
    matchNo: "2nd T20I",
    teams: ["Zimbabwe", "India"],
    startISO: "2026-07-25T12:00:00.000Z",
    venue: "Harare Sports Club, Harare",
    url: "https://www.espncricinfo.com/series/india-in-zimbabwe-2026-1530058/zimbabwe-vs-india-2nd-t20i-1530061/full-scorecard",
    state: "Finished",
    status: "India won by 90 runs",
    score: "IND 219/5 (20 ov) | ZIM 129 (17.5 ov)",
    scores: [
      { team: "IND", score: "219/5", overs: "20" },
      { team: "ZIM", score: "129", overs: "17.5" }
    ],
    playerOfMatch: ""
  },
  {
    id: "zim-ind-2026-t20-3-result",
    matchNo: "3rd T20I",
    teams: ["Zimbabwe", "India"],
    startISO: "2026-07-26T12:00:00.000Z",
    venue: "Harare Sports Club, Harare",
    url: "https://www.espncricinfo.com/series/india-in-zimbabwe-2026-1530058/zimbabwe-vs-india-3rd-t20i-1530062/full-scorecard",
    state: "Finished",
    status: "India won by 35 runs",
    score: "IND 192/5 (20 ov) | ZIM 157/7 (20 ov)",
    scores: [
      { team: "IND", score: "192/5", overs: "20" },
      { team: "ZIM", score: "157/7", overs: "20" }
    ],
    playerOfMatch: ""
  },
  {
    id: "sl-ind-2026-test-1-result",
    matchNo: "1st Test",
    teams: ["Sri Lanka", "India"],
    startISO: "2026-08-15T04:30:00.000Z",
    endISO: "2026-08-19T11:30:00.000Z",
    venue: "Galle",
    url: "https://www.espncricinfo.com/series/india-in-sri-lanka-2026-1543999/sri-lanka-vs-india-1st-test-1544001/full-scorecard",
    state: "Finished",
    status: "India won by 165 runs",
    score: "IND 462 & 193 | SL 284 & 206",
    scores: [
      { team: "IND", score: "462 & 193", overs: "" },
      { team: "SL", score: "284 & 206", overs: "" }
    ],
    playerOfMatch: ""
  },
  {
    id: "sl-ind-2026-test-2-result",
    matchNo: "2nd Test",
    teams: ["Sri Lanka", "India"],
    startISO: "2026-08-23T04:30:00.000Z",
    endISO: "2026-08-27T11:30:00.000Z",
    venue: "Colombo (SSC)",
    url: "https://www.espncricinfo.com/series/india-in-sri-lanka-2026-1543999/sri-lanka-vs-india-2nd-test-1544002/full-scorecard",
    state: "Finished",
    status: "Match drawn",
    score: "IND 503/9d | SL 290 & 429/9d (f/o)",
    scores: [
      { team: "IND", score: "503/9d", overs: "" },
      { team: "SL", score: "290 & 429/9d", overs: "" }
    ],
    playerOfMatch: ""
  },
  {
    id: "nz-ind-2026-test-1-result",
    matchNo: "1st Test",
    teams: ["New Zealand", "India"],
    startISO: "2026-11-18T22:00:00.000Z",
    endISO: "2026-11-23T05:00:00.000Z",
    venue: "Wellington",
    url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-1st-test-1539442/full-scorecard",
    state: "Finished",
    status: "Match drawn",
    score: "NZ 368 & 239/5 | IND 720/9d",
    scores: [
      { team: "NZ", score: "368 & 239/5", overs: "" },
      { team: "IND", score: "720/9d", overs: "" }
    ],
    playerOfMatch: ""
  },
  {
    id: "nz-ind-2026-test-2-result",
    matchNo: "2nd Test",
    teams: ["New Zealand", "India"],
    startISO: "2026-11-26T22:00:00.000Z",
    endISO: "2026-12-01T05:00:00.000Z",
    venue: "Christchurch",
    url: "https://www.espncricinfo.com/series/india-in-new-zealand-2026-27-1539421/new-zealand-vs-india-2nd-test-1539443/full-scorecard",
    state: "Finished",
    status: "Match drawn",
    score: "NZ 356 & 307/5d | IND 246 & 150/1",
    scores: [
      { team: "NZ", score: "356 & 307/5d", overs: "" },
      { team: "IND", score: "246 & 150/1", overs: "" }
    ],
    playerOfMatch: ""
  },
  {
    id: "ind-afg-2026-t20-1-result",
    matchNo: "1st T20I",
    teams: ["India", "Afghanistan"],
    startISO: "2026-09-13T14:00:00.000Z",
    venue: "Delhi",
    url: "https://www.espncricinfo.com/series/afghanistan-in-india-2026-1549583/india-vs-afghanistan-1st-t20i-1549586/full-scorecard",
    state: "Finished",
    status: "India won by 7 wickets (with 38 balls remaining)",
    score: "AFG 156/8 (20 ov) | IND 157/3 (13.4 ov)",
    scores: [
      { team: "AFG", score: "156/8", overs: "20" },
      { team: "IND", score: "157/3", overs: "13.4" }
    ],
    playerOfMatch: ""
  },
  {
    id: "ind-afg-2026-t20-2-result",
    matchNo: "2nd T20I",
    teams: ["India", "Afghanistan"],
    startISO: "2026-09-15T14:00:00.000Z",
    venue: "Delhi",
    url: "https://www.espncricinfo.com/series/afghanistan-in-india-2026-1549583/india-vs-afghanistan-2nd-t20i-1549587/full-scorecard",
    state: "Finished",
    status: "India won by 7 wickets (with 31 balls remaining)",
    score: "AFG 159/8 (20 ov) | IND 163/3 (14.5 ov)",
    scores: [
      { team: "AFG", score: "159/8", overs: "20" },
      { team: "IND", score: "163/3", overs: "14.5" }
    ],
    playerOfMatch: ""
  },
  {
    id: "ind-afg-2026-t20-3-result",
    matchNo: "3rd T20I",
    teams: ["India", "Afghanistan"],
    startISO: "2026-09-17T14:00:00.000Z",
    venue: "Delhi",
    url: "https://www.espncricinfo.com/series/afghanistan-in-india-2026-1549583/india-vs-afghanistan-3rd-t20i-1549588/full-scorecard",
    state: "Finished",
    status: "India won by 127 runs",
    score: "IND 221/7 (20 ov) | AFG 94 (14.1 ov)",
    scores: [
      { team: "IND", score: "221/7", overs: "20" },
      { team: "AFG", score: "94", overs: "14.1" }
    ],
    playerOfMatch: ""
  }
];

const WTC_SNAPSHOT = require(path.join(__dirname, "data/world-test-championship-2025-2027.json"));
const INDIA_SCHEDULE_UPDATE = require(path.join(__dirname, "data/india-men-schedule-updates.json"));
INDIA_FUTURE_FIXTURES.push(...INDIA_SCHEDULE_UPDATE.fixtures);
INDIA_RESULT_FIXTURES.push(...INDIA_SCHEDULE_UPDATE.results.map(fixture => ({
  ...fixture, state: "Finished", verifiedAt: INDIA_SCHEDULE_UPDATE.verifiedAt,
  scheduleSource: INDIA_SCHEDULE_UPDATE.source,
  timeTBA: !fixture.startISO.includes("T"), endISO: fixture.startISO.slice(0, 10), endTimeKnown: false,
  score: fixture.scores.map(row => `${row.team} ${row.score}${row.overs ? ` (${row.overs} ov)` : ""}`).join(" | ") || fixture.status
})));

function wtcSnapshotFixture(row, finished) {
  const [matchNo, team1, team2, startISO, endDate, venue, ...detail] = row;
  const matchPath = detail[finished ? 3 : 0];
  const short = team => Object.entries(MENS_TEAMS).find(([, name]) => name === team)?.[0].toUpperCase() || team;
  const scores = finished ? [
    { team: short(team1), score: detail[0], overs: "" },
    { team: short(team2), score: detail[1], overs: "" }
  ] : [];
  return {
    id: `wtc-${matchPath.match(/-(\d+)\/(?:full-scorecard|live-cricket-score)$/)?.[1]}`,
    matchNo, matchFormat: "TEST", teams: [team1, team2], startISO,
    endISO: endDate, endTimeKnown: false, venue,
    timeTBA: finished, url: `https://www.cricinfo.com/series/${matchPath}`,
    scheduleSource: WTC_SNAPSHOT.source, verifiedAt: WTC_SNAPSHOT.verifiedAt,
    ...(finished ? {
      state: "Finished", status: detail[2], scores,
      score: scores.map(score => `${score.team} ${score.score}`).join(" | "),
      playerOfMatch: ""
    } : {})
  };
}

const TEST_CHAMPIONSHIP_FIXTURES = WTC_SNAPSHOT.fixtures.map(row => wtcSnapshotFixture(row, false));
const TEST_RESULT_FIXTURES = WTC_SNAPSHOT.results.map(row => wtcSnapshotFixture(row, true));

// The 2026 tournament finished on 5 Jul 2026 (Australia beat England in the final),
// so there are no upcoming fixtures left; every match now lives in WOMENS_RESULT_FIXTURES.
const WOMENS_FUTURE_FIXTURES = [];

function scheduledFixtureState(fixture, now = Date.now()) {
  const start = Date.parse(fixture.startISO || "");
  if (!Number.isFinite(start)) return "Upcoming";
  if (start > now) return "Upcoming";

  return "Unknown";
}

function fixtureStartLabel(fixture) {
  const start = new Date(fixture.startISO || "");
  if (!Number.isFinite(start.getTime())) return "time TBA";
  if (fixture.timeTBA) {
    return start.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short"
    });
  }
  return start.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }) + " IST";
}

function scheduledFixtureStatus(fixture, state) {
  if (state === "Upcoming") {
    return fixture.venue ? `Starts ${fixtureStartLabel(fixture)} - ${fixture.venue}` : `Starts ${fixtureStartLabel(fixture)}`;
  }
  if (state === "Live") return "Match in progress - live score pending";
  return "Score/result awaiting verification";
}

function scheduledFixtureScore(state) {
  if (state === "Upcoming") return "Match not started";
  if (state === "Live") return "Live score pending";
  return "Score/result awaiting verification";
}

function scheduleFixtureToMatch(fixture, category) {
  const state = scheduledFixtureState(fixture);
  return {
    ...fixture,
    name: `${fixture.teams[0]} vs ${fixture.teams[1]}`,
    category,
    state,
    resultPending: state === "Unknown",
    status: scheduledFixtureStatus(fixture, state),
    source: state === "Upcoming" ? "Local schedule copy" : "Local schedule pending result",
    score: scheduledFixtureScore(state),
    scores: [],
    playerOfMatch: "",
    liveDetails: { venue: fixture.venue || "" },
    liveScorecard: null,
    rawText: ""
  };
}

function hasSameScheduledMatch(matches, fixture, category) {
  return matches.some(match => {
    if (match.category !== category) return false;
    const sameTeams = [...(match.teams || [])].sort().join("|") === [...fixture.teams].sort().join("|");
    const sameDate = match.startISO && fixture.startISO && match.startISO.slice(0, 10) === fixture.startISO.slice(0, 10);
    const matchFormat = fixtureFormatKey(match), fixtureFormat = fixtureFormatKey(fixture);
    const sameFormat = matchFormat === "match" || fixtureFormat === "match" || matchFormat === fixtureFormat;
    return sameTeams && sameDate && sameFormat;
  });
}

const WOMENS_RESULT_FIXTURES = [
  {
    id: "wwc-2026-24-result",
    matchNo: "24th Match - Group A",
    teams: ["South Africa Women", "Netherlands Women"],
    startISO: "2026-06-25T17:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.cricbuzz.com/live-cricket-scores/121967/rsaw-vs-nedw-24th-match-group-a-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "South Africa Women won by 88 runs",
    score: "RSAW 208/1 (20 ov) | NEDW 120/8 (20 ov)",
    scores: [
      { team: "RSAW", score: "208/1", overs: "20" },
      { team: "NEDW", score: "120/8", overs: "20" }
    ],
    playerOfMatch: "Tazmin Brits"
  },
  {
    id: "wwc-2026-25-result",
    matchNo: "25th Match - Group B",
    teams: ["Scotland Women", "Sri Lanka Women"],
    startISO: "2026-06-26T17:30:00.000Z",
    venue: "Emirates Old Trafford, Manchester",
    url: "https://www.cricbuzz.com/live-cricket-scores/121972/scow-vs-slw-25th-match-group-b-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Sri Lanka Women won by 3 wickets",
    score: "SCOW 151/6 (20 ov) | SLW 154/7 (19.5 ov)",
    scores: [
      { team: "SCOW", score: "151/6", overs: "20" },
      { team: "SLW", score: "154/7", overs: "19.5" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-26-result",
    matchNo: "26th Match - Group A",
    teams: ["Pakistan Women", "Netherlands Women"],
    startISO: "2026-06-27T09:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.cricbuzz.com/live-cricket-scores/121978/pakw-vs-nedw-26th-match-group-a-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Pakistan Women won by 37 runs",
    score: "PAKW 126/6 (20 ov) | NEDW 89",
    scores: [
      { team: "PAKW", score: "126/6", overs: "20" },
      { team: "NEDW", score: "89", overs: "" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-27-result",
    matchNo: "27th Match - Group B",
    teams: ["West Indies Women", "Ireland Women"],
    startISO: "2026-06-27T13:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.cricbuzz.com/live-cricket-scores/121983/wiw-vs-irew-27th-match-group-b-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Ireland Women won by 6 wickets",
    score: "WIW 128/7 (20 ov) | IREW 129/4 (18.1 ov)",
    scores: [
      { team: "WIW", score: "128/7", overs: "20" },
      { team: "IREW", score: "129/4", overs: "18.1" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-28-result",
    matchNo: "28th Match - Group B",
    teams: ["New Zealand Women", "England Women"],
    startISO: "2026-06-27T17:30:00.000Z",
    venue: "Kennington Oval, London",
    url: "https://www.cricbuzz.com/live-cricket-scores/121994/engw-vs-nzw-28th-match-group-b-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "England Women won by 9 wickets",
    score: "NZW 163/6 (20 ov) | ENGW 164/1 (17.2 ov)",
    scores: [
      { team: "NZW", score: "163/6", overs: "20" },
      { team: "ENGW", score: "164/1", overs: "17.2" }
    ],
    playerOfMatch: "Danni Wyatt-Hodge"
  },
  {
    id: "wwc-2026-31-result",
    matchNo: "31st Match - 1st Semi-final",
    teams: ["Australia Women", "West Indies Women"],
    startISO: "2026-06-30T13:30:00.000Z",
    venue: "Kennington Oval, London",
    state: "Finished",
    status: "Australia Women won by 8 wickets",
    score: "WIW 125/7 (20 ov) | AUSW 126/2 (17.4 ov)",
    scores: [
      { team: "WIW", score: "125/7", overs: "20" },
      { team: "AUSW", score: "126/2", overs: "17.4" }
    ],
    playerOfMatch: "Beth Mooney"
  },
  {
    id: "wwc-2026-32-result",
    matchNo: "32nd Match - 2nd Semi-final",
    teams: ["England Women", "South Africa Women"],
    startISO: "2026-07-02T17:30:00.000Z",
    venue: "Kennington Oval, London",
    state: "Finished",
    status: "England Women won by 40 runs",
    score: "ENGW 169/5 (20 ov) | RSAW 129/8 (20 ov)",
    scores: [
      { team: "ENGW", score: "169/5", overs: "20" },
      { team: "RSAW", score: "129/8", overs: "20" }
    ],
    playerOfMatch: "Nat Sciver-Brunt"
  },
  {
    id: "wwc-2026-19-result",
    matchNo: "19th Match - Group B",
    teams: ["New Zealand Women", "Scotland Women"],
    startISO: "2026-06-23T09:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.cricbuzz.com/live-cricket-scores/121928/nzw-vs-scow-19th-match-group-b-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "New Zealand Women won by 6 wickets",
    score: "SCOW 131/7 (20 ov) | NZW 132/4 (18.2 ov)",
    scores: [
      { team: "SCOW", score: "131/7", overs: "20" },
      { team: "NZW", score: "132/4", overs: "18.2" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-20-result",
    matchNo: "20th Match - Group B",
    teams: ["Ireland Women", "Sri Lanka Women"],
    startISO: "2026-06-23T13:30:00.000Z",
    venue: "County Ground, Bristol",
    url: "https://www.cricbuzz.com/live-cricket-scores/121934/slw-vs-irew-20th-match-group-b-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Sri Lanka Women won by 9 wickets",
    score: "IREW 130/5 (20 ov) | SLW 134/1 (15.3 ov)",
    scores: [
      { team: "IREW", score: "130/5", overs: "20" },
      { team: "SLW", score: "134/1", overs: "15.3" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-23-result",
    matchNo: "23rd Match - Group A",
    teams: ["India Women", "Bangladesh Women"],
    startISO: "2026-06-25T13:30:00.000Z",
    venue: "Emirates Old Trafford, Manchester",
    url: "https://www.cricbuzz.com/live-cricket-scores/121961/indw-vs-banw-23rd-match-group-a-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "India Women won by 5 wickets",
    score: "BANW 136/8 (20 ov) | INDW 139/5 (16.5 ov)",
    scores: [
      { team: "BANW", score: "136/8", overs: "20" },
      { team: "INDW", score: "139/5", overs: "16.5" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-29-result",
    matchNo: "29th Match - Group A",
    teams: ["South Africa Women", "Bangladesh Women"],
    startISO: "2026-06-28T09:30:00.000Z",
    venue: "Lord's, London",
    url: "https://www.cricbuzz.com/live-cricket-scores/122005/rsaw-vs-banw-29th-match-group-a-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "South Africa Women won by 4 wickets",
    score: "BANW 117/5 (20 ov) | RSAW 118/6 (19.2 ov)",
    scores: [
      { team: "BANW", score: "117/5", overs: "20" },
      { team: "RSAW", score: "118/6", overs: "19.2" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-30-result",
    matchNo: "30th Match - Group A",
    teams: ["Australia Women", "India Women"],
    startISO: "2026-06-28T13:30:00.000Z",
    venue: "Lord's, London",
    url: "https://www.cricbuzz.com/live-cricket-scores/122011/ausw-vs-indw-30th-match-group-a-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Australia Women won by 6 wickets",
    score: "INDW 170/4 (20 ov) | AUSW 172/4 (19 ov)",
    scores: [
      { team: "INDW", score: "170/4", overs: "20" },
      { team: "AUSW", score: "172/4", overs: "19" }
    ],
    playerOfMatch: ""
  },
  {
    id: "wwc-2026-33-result",
    matchNo: "33rd Match - Final",
    teams: ["Australia Women", "England Women"],
    startISO: "2026-07-05T14:30:00.000Z",
    venue: "Lord's, London",
    url: "https://www.cricbuzz.com/live-cricket-scores/122033/engw-vs-ausw-final-icc-womens-t20-world-cup-2026",
    state: "Finished",
    status: "Australia Women won by 7 wickets",
    score: "ENGW 150/4 (20 ov) | AUSW 153/3 (17.1 ov)",
    scores: [
      { team: "ENGW", score: "150/4", overs: "20" },
      { team: "AUSW", score: "153/3", overs: "17.1" }
    ],
    playerOfMatch: ""
  }
];

const TEAM_SHORT = {
  "Australia Women": "AUSW", "Bangladesh Women": "BANW",
  "England Women": "ENGW", "India Women": "INDW", "Ireland Women": "IREW",
  "New Zealand Women": "NZW", "Netherlands Women": "NEDW",
  "Pakistan Women": "PAKW", "Scotland Women": "SCOW",
  "South Africa Women": "RSAW", "Sri Lanka Women": "SLW",
  "West Indies Women": "WIW", "Zimbabwe Women": "ZIMW",
  "Thailand Women": "THAW", "Hong Kong Women": "HKW", "Japan Women": "JPNW"
  ,"Afghanistan": "AFG", "Australia": "AUS", "Bangladesh": "BAN",
  "England": "ENG", "India": "IND", "Ireland": "IRE", "New Zealand": "NZ",
  "Pakistan": "PAK", "South Africa": "RSA", "Sri Lanka": "SL",
  "West Indies": "WI", "Zimbabwe": "ZIM"
};

const ALL_SHORTS = Object.values(TEAM_SHORT);

const INDIA_WOMEN_SNAPSHOT = require(path.join(__dirname, "data/india-women-schedule.json"));
function indiaWomenSnapshotFixture(row, finished) {
  const [matchNo, matchFormat, team1, team2, startISO, endISO, venue, ...detail] = row;
  const matchPath = detail[finished ? 5 : 0];
  const matchId = matchPath.match(/-(\d+)\/(?:full-scorecard|live-cricket-score)$/)[1];
  const scores = finished ? [
    { team: getTeamShort(team1), score: detail[0], overs: detail[1] },
    { team: getTeamShort(team2), score: detail[2], overs: detail[3] }
  ] : [];
  return {
    id: `india-women-${matchId}`,
    matchNo, matchFormat, teams: [team1, team2], startISO, endISO, venue,
    endTimeKnown: false, timeTBA: finished,
    ...(matchFormat === "TEST" ? { scheduledDays: INDIA_WOMEN_SNAPSHOT.testDaysByMatchId[matchId] } : {}),
    url: `https://www.cricinfo.com/series/${matchPath}`,
    scheduleSource: INDIA_WOMEN_SNAPSHOT.source, verifiedAt: INDIA_WOMEN_SNAPSHOT.verifiedAt,
    ...(finished ? { state: "Finished", status: detail[4], scores,
      score: scores.map(score => `${score.team} ${score.score}${score.overs ? ` (${score.overs} ov)` : ""}`).join(" | ")
    } : {})
  };
}
const INDIA_WOMEN_FUTURE_FIXTURES = INDIA_WOMEN_SNAPSHOT.fixtures.map(row => indiaWomenSnapshotFixture(row, false));
const INDIA_WOMEN_RESULT_FIXTURES = INDIA_WOMEN_SNAPSHOT.results.map(row => indiaWomenSnapshotFixture(row, true));

function isInternationalMatch(match) {
  return !/warm[-\s]?up|tour[-\s]match|practice|development|emerging/i.test(`${match?.matchNo || ""} ${match?.url || ""}`);
}

function clean(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPlayersOfMatch(html) {
  const source = String(html || "").replace(/\\"/g, '"');
  const names = [];
  for (const section of source.matchAll(/"playersOfTheMatch"\s*:\s*\[(.*?)\]/gis)) {
    for (const player of section[1].matchAll(/"name"\s*:\s*"([^"]+)"/gi)) {
      names.push(clean(player[1]));
    }
  }
  if (!names.length) {
    const profile = source.match(/PLAYER OF THE MATCH[\s\S]{0,600}?title="View Profile Of ([^"]+)"/i);
    if (profile) names.push(clean(profile[1]));
  }
  return [...new Set(names.filter(Boolean))].join(" & ");
}

function oversToDecimal(oversText) {
  const text = clean(oversText).replace(/ov/i, "").replace(/[()]/g, "").trim();

  if (!text) return null;

  const parts = text.split(".");
  const overs = parseInt(parts[0] || "0", 10);
  const balls = parts.length > 1 ? parseInt(parts[1] || "0", 10) : 0;

  if (Number.isNaN(overs) || Number.isNaN(balls)) return null;

  return overs + balls / 6;
}

function normalizeOversText(oversText) {
  const text = clean(oversText);
  if (!text) return "";
  const [wholeText, ballsText = "0"] = text.split(".");
  let whole = parseInt(wholeText, 10);
  let balls = parseInt(ballsText, 10);
  if (Number.isNaN(whole) || Number.isNaN(balls)) return text;
  whole += Math.floor(balls / 6);
  balls %= 6;
  return balls ? `${whole}.${balls}` : String(whole);
}

function calculateRR(scoreText, oversText) {
  const runsMatch = clean(scoreText).match(/(\d+)/);
  const runs = runsMatch ? parseInt(runsMatch[1], 10) : null;
  const overs = oversToDecimal(oversText);

  if (runs === null || !overs || overs <= 0) return "";

  return (runs / overs).toFixed(2);
}

function extractOwnResult(text, teams) {
  const source = clean(text);
  if (/^(?:match\s+)?(?:no result|abandon|cancel|tied|drawn)/i.test(source)) return source;
  const shorts = (teams || []).map(getTeamShort).filter(Boolean);
  const escapedShorts = shorts.map(short => short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (
    escapedShorts.length >= 2 &&
    (
      new RegExp(`\\b${escapedShorts[0]}\\s+vs\\s+${escapedShorts[1]}\\s+-\\s+(?:Draw|Match drawn)\\b`, "i").test(source) ||
      new RegExp(`\\b${escapedShorts[1]}\\s+vs\\s+${escapedShorts[0]}\\s+-\\s+(?:Draw|Match drawn)\\b`, "i").test(source)
    )
  ) {
    return "Match drawn";
  }
  for (const team of teams) {
    const escaped = team.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(
      new RegExp(`${escaped}\\s+won\\s+by\\s+(\\d+)\\s+(runs?|wkts?|wickets?)`, "i")
    );
    if (match) {
      const margin = Number(match[1]);
      const unit = /wkt|wicket/i.test(match[2])
        ? margin === 1 ? "wicket" : "wickets"
        : margin === 1 ? "run" : "runs";
      return `${team} won by ${margin} ${unit}`;
    }
  }
  return "";
}

function deriveT20ChaseStatus(scores) {
  if (!Array.isArray(scores) || scores.length < 2) return "";
  const rows = scores.map(score => ({
    score,
    runs: parseInt(String(score.score).match(/\d+/)?.[0] || "NaN", 10),
    balls: (() => {
      const [overs, balls = "0"] = String(score.overs || "").split(".");
      return Number(overs) * 6 + Number(balls);
    })()
  }));
  const first = rows.find(row => row.balls === 120);
  const chase = rows.find(row => row !== first && row.balls < 120);
  if (!first || !chase || !Number.isFinite(first.runs) || !Number.isFinite(chase.runs)) return "";
  const needed = Math.max(first.runs + 1 - chase.runs, 0);
  const ballsLeft = Math.max(120 - chase.balls, 0);
  return needed > 0 ? `Need ${needed} off ${ballsLeft}b` : `${chase.score.team} won`;
}

function deriveTestLeadStatus(scores) {
  if (!Array.isArray(scores) || scores.length < 2) return "";
  const totals = scores.map(score => ({
    team: score.team,
    total: String(score.score || "").split("&")
      .map(part => parseInt(part.match(/\d+/)?.[0] || "0", 10))
      .reduce((sum, runs) => sum + runs, 0)
  }));
  totals.sort((a, b) => b.total - a.total);
  const lead = totals[0].total - totals[1].total;
  return lead > 0 ? `${totals[0].team} lead by ${lead}` : "Scores level";
}

function deriveTestContext(scores, teams) {
  if (!Array.isArray(scores) || scores.length < 2) return null;
  const rows = scores.map(score => {
    const parts = String(score.score || "").split("&").map(part => part.trim());
    return {
      score,
      parts,
      runs: parts.map(part => parseInt(part.match(/\d+/)?.[0] || "0", 10)),
      wickets: parts.map(part => parseInt(part.match(/\/(\d+)/)?.[1] || "10", 10))
    };
  });
  if (!rows.every(row => row.parts.length >= 2)) return null;
  const chasing = rows.find(row => row.wickets[1] < 10) || rows[1];
  const defending = rows.find(row => row !== chasing);
  const target = defending.runs.reduce((sum, value) => sum + value, 0) - chasing.runs[0] + 1;
  const needed = Math.max(target - chasing.runs[1], 0);
  const wicketsLeft = Math.max(10 - chasing.wickets[1], 0);
  const fullTeam = teams.find(team => getTeamShort(team) === chasing.score.team) || chasing.score.team;
  chasing.score.isCurrent = true;
  return {
    battingTeam: chasing.score.team,
    target,
    needed,
    wicketsLeft,
    status: `${fullTeam} need ${needed} runs to win`
  };
}

function extractJsonObjectAfter(source, marker, fromIndex = 0) {
  const markerIndex = source.indexOf(marker, Math.max(0, fromIndex));
  if (markerIndex < 0) return null;
  const start = source.indexOf("{", markerIndex + marker.length);
  if (start < 0) return null;
  let depth = 0, quoted = false, escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) {
      try { return JSON.parse(source.slice(start, index + 1)); }
      catch { return null; }
    }
  }
  return null;
}

function resultSignature(status, teams = []) {
  const text = clean(status).toLowerCase();
  if (/^(?:match\s+)?(?:no result\b|abandon(?:ed)?\b|cancel(?:led|ed)\b)/.test(text)) return "no-result";
  if (/^(?:match\s+)?drawn?\b/.test(text)) return "draw";
  if (/^(?:match\s+)?tie(?:d)?\b/.test(text)) return "tie";
  const winners = teams.filter(team => text.includes(`${team.toLowerCase()} won`));
  const winner = winners.length === 1 && text.startsWith(`${winners[0].toLowerCase()} won`) ? winners[0] : null;
  const margin = text.match(/won by (\d+) (run|wkt|wicket)/);
  return winner ? `winner:${winner}:${margin?.[1] || ""}:${margin ? /wkt|wicket/.test(margin[2]) ? "wickets" : "runs" : ""}` : "";
}

function cricinfoMatchId(match) {
  return String(match?.espnMatchId || "")
    || String(match?.url || "").match(/-(\d+)\/(?:full-scorecard|live-cricket-score)(?:[?#]|$)/)?.[1]
    || String(match?.url || "").match(/\/cricket\/series\/[^/]+\/(?:game|scorecard)\/(\d+)\//)?.[1] || "";
}

function espnVerificationMonths(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).formatToParts(new Date(now));
  const year = Number(parts.find(part => part.type === "year").value);
  const month = Number(parts.find(part => part.type === "month").value);
  const previous = new Date(Date.UTC(year, month - 2, 1));
  return [`${year}${String(month).padStart(2, "0")}`, `${previous.getUTCFullYear()}${String(previous.getUTCMonth() + 1).padStart(2, "0")}`];
}

const ESPN_TEAM_ALIASES = {
  "IND Women": "India Women", "ENG Women": "England Women", "AUS Women": "Australia Women",
  "SA Women": "South Africa Women", "NZ Women": "New Zealand Women", "SL Women": "Sri Lanka Women",
  "WI Women": "West Indies Women", "BAN Women": "Bangladesh Women", "PAK Women": "Pakistan Women", "ZIM Women": "Zimbabwe Women"
};

// ESPN publishes Cricinfo match IDs in this state; navigation and unrelated games are never result evidence.
function parseEspnResults(html, config, checkedAt = Date.now()) {
  const state = extractJsonObjectAfter(String(html), "window.__INITIAL_STATE__");
  const board = state?.scoreboard;
  if (!Array.isArray(board?.leagues) || !String(board.meta?.canonical || "").startsWith(`/cricket/scores/team/${config.teamId}/`)) {
    throw new Error("ESPN did not return the requested team's structured scoreboard");
  }
  const knownFixtures = [...INDIA_FUTURE_FIXTURES, ...INDIA_RESULT_FIXTURES, ...INDIA_WOMEN_FUTURE_FIXTURES, ...INDIA_WOMEN_RESULT_FIXTURES];
  const matches = [];
  for (const league of board.leagues) {
    for (const event of league.events || []) {
      if (event.gameState !== "final" || !/^\d+$/.test(String(event.gameId))) continue;
      const start = Date.parse(event.date);
      if (!Number.isFinite(start) || start > checkedAt) continue;
      const order = event.teams?.teamsOrder || ["home", "away"];
      if (order.length !== 2 || new Set(order).size !== 2 || order.some(key => !["home", "away"].includes(key))) continue;
      const rows = order.map(key => event.teams[key]);
      if (!rows.every(Boolean) || !rows.some(team => String(team.id) === config.teamId)) continue;
      const teams = rows.map(team => ESPN_TEAM_ALIASES[clean(team.name)] || clean(team.name));
      if (!teams.includes(config.teamName) || teams.some(team => !Object.values(CRICKET_TEAMS).includes(team))) continue;
      const fixture = knownFixtures.find(match => cricinfoMatchId(match) === String(event.gameId));
      if (fixture && [...fixture.teams].sort().join("|") !== [...teams].sort().join("|")) continue;
      const format = fixtureFormatKey(fixture || { matchNo: event.info, name: league.name, url: event.gameUrl });
      if (format === "match" || !isInternationalMatch({ matchNo: event.info, url: event.gameUrl })) continue;
      let status = clean(event.note || event.statusText);
      for (const [alias, name] of Object.entries(ESPN_TEAM_ALIASES)) {
        if (status.startsWith(`${alias} `)) status = `${name}${status.slice(alias.length)}`;
      }
      if (!resultSignature(status, teams)) continue;
      let url;
      try { url = new URL(event.gameUrl || "", "https://www.espn.com"); }
      catch { continue; }
      if (url.hostname !== "www.espn.com" || !url.pathname.includes(`/game/${event.gameId}/`)) continue;
      const scores = rows.map((team, index) => ({
        team: getTeamShort(teams[index]), score: clean(team.runDetails),
        overs: clean(team.overDetails).match(/\(?(\d+(?:\.\d)?)\s*(?:\/\d+)?\s*ov/)?.[1] || ""
      })).filter(row => /^\d+(?:\/\d+)?d?(?:\s*&\s*\d+(?:\/\d+)?d?)*$/.test(row.score));
      matches.push({
        id: `espn-result-${event.gameId}`, espnMatchId: String(event.gameId),
        name: getMatchName(teams), teams, category: config.category,
        matchNo: fixture?.matchNo || clean(event.info).split(",")[0],
        matchFormat: format === "test" ? "TEST" : format === "odi" ? "ODI" : "T20I",
        startISO: new Date(start).toISOString(), state: "Finished", status, scores,
        score: scores.map(row => `${row.team} ${row.score}${row.overs ? ` (${row.overs} ov)` : ""}`).join(" | ") || status,
        url: url.href, source: "ESPN Cricket", resultPending: false,
        verifiedAt: new Date(checkedAt).toISOString(), timeTBA: false,
        venue: fixture?.venue || clean(event.info).match(/\bat\s+(.+?),\s+[A-Z][a-z]{2}\s+\d/)?.[1] || "",
        ...(fixture?.scheduledDays ? { scheduledDays: fixture.scheduledDays } : {}),
        liveDetails: {}, rawText: status,
        verification: { status: "verified", provider: "ESPN Cricket", checkedAt: new Date(checkedAt).toISOString(), url: url.href }
      });
    }
  }
  return matches;
}

async function fetchEspnResultsPage(url) {
  const response = await axios.get(url, { timeout: 10000, headers: {
    "User-Agent": "Mozilla/5.0", Accept: "text/html", "Cache-Control": "no-cache"
  } });
  return response.data;
}

async function getEspnIndiaResults() {
  const configs = [
    { teamId: "6", teamName: "India", slug: "india", category: INDIA_CATEGORY },
    { teamId: "1812", teamName: "India Women", slug: "india-women", category: INDIA_WOMEN_CATEGORY }
  ];
  const entries = await Promise.all(configs.flatMap(config => {
    const fixtures = config.teamId === "6" ? [...INDIA_FUTURE_FIXTURES, ...INDIA_RESULT_FIXTURES] : [...INDIA_WOMEN_FUTURE_FIXTURES, ...INDIA_WOMEN_RESULT_FIXTURES];
    const latest = fixtures.filter(match => Date.parse(match.startISO) <= Date.now()).sort((a,b) => Date.parse(b.startISO)-Date.parse(a.startISO))[0];
    const months = [...new Set([...espnVerificationMonths(), ...(latest ? [espnVerificationMonths(Date.parse(latest.startISO))[0]] : [])])];
    return months.map(async month => {
      const url = `https://www.espn.com/cricket/scores/team/${config.teamId}/${config.slug}?date=${month}`;
      const previous = espnResultCache.get(url);
      const ttl = previous?.status === "available" ? ESPN_RESULT_TTL_MS : 30000;
      if (previous && Date.now() - previous.attemptedAt < ttl) return previous;
      if (!espnResultPromises.has(url)) {
        const promise = (async () => {
          let entry;
          try {
            const html = await fetchEspnResultsPage(url);
            const checkedAt = Date.now();
            entry = { url, teamId: config.teamId, status: "available", attemptedAt: checkedAt,
              checkedAt: new Date(checkedAt).toISOString(), matches: parseEspnResults(html, config, checkedAt) };
          } catch {
            entry = { url, teamId: config.teamId, status: "unavailable", attemptedAt: Date.now(),
              checkedAt: previous?.checkedAt || null, matches: previous?.matches || [] };
          }
          espnResultCache.set(url, entry);
          return entry;
        })().finally(() => espnResultPromises.delete(url));
        espnResultPromises.set(url, promise);
      }
      return espnResultPromises.get(url);
    });
  }));
  const confirmed = new Map();
  for (const saved of savedEspnResults) {
    if (Date.parse(saved.checkedAt) > Date.now() || Date.parse(saved.startISO) > Date.now()) continue;
    const category = saved.teams.includes("India Women") ? INDIA_WOMEN_CATEGORY : INDIA_CATEGORY;
    confirmed.set(`${category}|${saved.espnMatchId}`, {
      ...saved, id: `espn-result-${saved.espnMatchId}`, category,
      name: getMatchName(saved.teams), state: "Finished", resultPending: false,
      source: "ESPN Cricket (saved verified result)", verifiedAt: saved.checkedAt, timeTBA: false,
      score: saved.scores.map(row => `${row.team} ${row.score}${row.overs ? ` (${row.overs} ov)` : ""}`).join(" | ") || saved.status,
      rawText: saved.status,
      verification: { status: "verified", provider: "ESPN Cricket", checkedAt: saved.checkedAt, url: saved.url, saved: true }
    });
  }
  for (const entry of espnResultCache.values()) {
    for (const match of entry.matches) {
      const key = `${match.category}|${match.espnMatchId}`;
      if (!confirmed.has(key) || confirmed.get(key).verifiedAt < match.verifiedAt) confirmed.set(key, match);
    }
  }
  return { matches: [...confirmed.values()], checks: entries.map(({ matches, ...entry }) => entry) };
}

function matchesEspnIdentity(match, fact) {
  if (match.category !== fact.category || fixtureFormatKey(match) !== fixtureFormatKey(fact)) return false;
  if ([...(match.teams || [])].sort().join("|") !== [...fact.teams].sort().join("|")) return false;
  const id = cricinfoMatchId(match);
  if (id && id !== fact.espnMatchId) return false;
  const date = Date.parse(match.startISO || "");
  return Number.isFinite(date) && (id ? Math.abs(date - Date.parse(fact.startISO)) < 86400000 : match.startISO.slice(0, 10) === fact.startISO.slice(0, 10));
}

function crossCheckEspnResults(matches, verification) {
  const checked = matches.map(match => {
    if (![INDIA_CATEGORY, INDIA_WOMEN_CATEGORY].includes(match.category) || !["Finished", "Unknown"].includes(match.state)) return match;
    const teamId = match.category === INDIA_CATEGORY ? "6" : "1812";
    const check = verification.checks.find(entry => entry.teamId === teamId && entry.url.endsWith(`date=${String(match.startISO || "").slice(0, 7).replace("-", "")}`));
    return { ...match, verification: { provider: "ESPN Cricket", status: check?.status === "available" ? "not-covered" : "unavailable", checkedAt: check?.checkedAt || null } };
  });
  for (const fact of verification.matches) {
    const original = matches.find(match => matchesEspnIdentity(match, fact));
    const idCollision = matches.some(match => cricinfoMatchId(match) === fact.espnMatchId && !matchesEspnIdentity(match, fact));
    if (!original && idCollision) continue;
    const originalOutcome = original && resultSignature(original.status, original.teams);
    checked.push({
      ...original, ...fact, id: original?.id || fact.id,
      playerOfMatch: resultSignature(fact.status, fact.teams).startsWith("winner:") ? original?.playerOfMatch || "" : "",
      liveDetails: { venue: fact.venue || original?.liveDetails?.venue || "" },
      verification: { ...fact.verification, previousStatus: original?.status || "",
        agreement: originalOutcome ? originalOutcome === resultSignature(fact.status, fact.teams) : null }
    });
  }
  return checked;
}

// A Cricbuzz match page embeds ~60 other matches, so neither block can be found by position
// relative to a bare "matchId". The first such hit sits in the commentary payload, far above any
// score block: lastIndexOf then found no "matchInfo" at all and fell back (via Math.max(0, -1))
// to the FIRST one in the document, while the forward scan picked up whatever "matchScore" came
// next -- another match's. That is how the women's ODI came to render the men's scores.
// The document holds both shapes. The one the old code landed on carries {id, name, shortName}
// with players, no venueInfo/startDate/endDate, no currBatTeamId, a truncated status, and team1
// and team2 in the reverse order of the scorecard; it is never followed by a matchScore. The
// scorecard shape carries {teamId, teamName, teamSName} and is immediately followed by its own
// matchScore. So pair them: accept a matchInfo for this match only when a matchScore sits between
// it and the next matchInfo. The earliest such pair is also the freshest.
function extractEmbeddedMatchData(html, url) {
  const id = String(getMatchId(url));
  const source = String(html).replace(/\\"/g, '"');
  const markers = [...source.matchAll(/"matchInfo":/g)].map(match => match.index);
  for (let index = 0; index < markers.length; index += 1) {
    const matchInfo = extractJsonObjectAfter(source, '"matchInfo":', markers[index]);
    if (!matchInfo || String(matchInfo.matchId) !== id) continue;
    const nextInfoMarker = markers[index + 1] ?? source.length;
    const scoreMarker = source.indexOf('"matchScore":', markers[index]);
    if (scoreMarker < 0 || scoreMarker >= nextInfoMarker) continue;
    const matchScore = extractJsonObjectAfter(source, '"matchScore":', scoreMarker);
    if (matchScore) return { matchInfo, matchScore };
  }
  return null;
}

function extractOwnMatchPanel($) {
  const panel = $("#miniscore-branding-container, #sticky-mcomplete, .cb-min-inf").first();
  if (!panel.length) return { text: "", status: "" };
  const readText = node => node.type === "text" ? node.data
    : /^(script|style)$/.test(node.name || "") ? ""
    : (node.children || []).map(readText).join(" ");
  const text = clean(readText(panel[0])).replace(/\(\s*(\d+(?:\.\d+)?)\s*\)/g, "($1)");
  const status = clean(panel.find(".text-cbTxtLive, .text-cbLive, .text-cbTextLink, .cb-text-live, .cb-text-complete, .cb-text-preview").first().text());
  return { text, status };
}

function structuredLimitedOversScores(embedded) {
  return structuredTestScores(embedded).map(row => {
    const latest = row.innings[row.innings.length - 1];
    const overs = normalizeOversText(latest.overs);
    return { ...row, overs, rr: calculateRR(String(latest.runs), overs) };
  });
}

// Cricbuzz ships two shapes for these team objects: {teamId, teamSName} on the scorecard
// payload and {id, name} on the squad-style one. Read whichever is present, or the short name
// comes out undefined and the score line renders as "undefined 82/1 (13 ov)".
function structuredTeamShort(team) {
  return team?.teamSName || team?.teamShortName || getTeamShort(team?.teamName || team?.name || "");
}

function structuredTeamId(team) {
  return team?.teamId ?? team?.id;
}

function structuredTestScores(embedded) {
  const { matchInfo, matchScore } = embedded;
  return [
    [matchInfo?.team1, matchScore?.team1Score],
    [matchInfo?.team2, matchScore?.team2Score]
  ].map(([team, score]) => {
    const innings = [score?.inngs1, score?.inngs2].filter(Boolean);
    if (!innings.length) return null;
    const shortName = structuredTeamShort(team);
    if (!shortName) return null;
    const parts = innings.map(item => `${item.runs}${item.wickets < 10 ? `/${item.wickets || 0}` : ""}`);
    const latest = innings[innings.length - 1];
    const teamId = structuredTeamId(team);
    const isCurrent = teamId !== undefined && teamId === matchInfo?.currBatTeamId;
    const normalizedOvers = normalizeOversText(latest.overs);
    return {
      team: shortName,
      score: parts.join(" & "),
      overs: isCurrent ? normalizedOvers : "",
      rr: isCurrent ? calculateRR(String(latest.runs), normalizedOvers) : "",
      isCurrent,
      innings,
      raw: parts.join(" & ")
    };
  }).filter(Boolean);
}



function isValidScoreCandidate(runs, wickets, overs) {
  const r = parseInt(runs, 10);
  const w = parseInt(wickets, 10);
  const o = oversToDecimal(overs);

  if (Number.isNaN(r) || Number.isNaN(w)) return false;
  if (w < 0 || w > 10) return false;
  if (overs && (o === null || o < 0 || o > 300)) return false;

  return true;
}

function getMatchId(url) {
  const parts = String(url || "").split("/").filter(Boolean);
  return parts.find(part => /^\d+$/.test(part)) || url;
}

function getSlug(url) {
  const parts = String(url || "").split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

function parseTeams(slug) {
  const lower = String(slug || "").toLowerCase();
  const match = lower.match(/^([a-z]+)-vs-([a-z]+)/);

  if (!match) return [];

  const first = CRICKET_TEAMS[match[1]];
  const second = CRICKET_TEAMS[match[2]];

  return [first, second].filter(Boolean);
}

function getTeamShort(teamName) {
  return TEAM_SHORT[teamName] || clean(teamName).toUpperCase();
}

function getMatchCategory(slug, teams) {
  const lower = String(slug || "").toLowerCase();
  if (teams.length !== 2) return "";
  if (teams.includes("India Women") && !isInternationalMatch({ url: slug })) return "";
  if (lower.includes("women") && lower.includes("world-cup")) return WOMENS_CATEGORY;
  if (teams.includes("India Women")) return INDIA_WOMEN_CATEGORY;
  if (teams.includes("India")) return INDIA_CATEGORY;
  if (/\btest\b/i.test(lower) && !lower.includes("women")) return ENG_NZ_CATEGORY;
  return "";
}

function getMatchName(teams, slug) {
  if (teams.length >= 2) return `${teams[0]} vs ${teams[1]}`;

  return slug
    .replace(/-\d+(st|nd|rd|th)-match.*/i, "")
    .split("-")
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

async function fetchHtml(url, timeout = 8000) {
  const finalUrl = `${url}${url.includes("?") ? "&" : "?"}_=${Date.now()}`;

  const response = await axios.get(finalUrl, {
    timeout,
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.cricbuzz.com/",
      "Cache-Control": "no-cache",
      Pragma: "no-cache"
    }
  });

  return response.data;
}

function extractStatus(titleText, detailText) {
  const title = clean(titleText);
  const detail = clean(detailText);

  const titleParts = title.split(" - ");
  const titleStatus = titleParts.length >= 2
    ? clean(titleParts.slice(1).join(" - "))
    : "";

  if (titleStatus && !/^(complete|completed)$/i.test(titleStatus)) {
    return titleStatus;
  }

  const usefulPatterns = [
    /[A-Z]{2,5}\s+opt to bat/i,
    /[A-Z]{2,5}\s+opt to bowl/i,
    /[A-Z]{2,5}\s+chose to bat/i,
    /[A-Z]{2,5}\s+chose to bowl/i,
    /[A-Z]{2,5}\s+elected to bat/i,
    /[A-Z]{2,5}\s+elected to bowl/i,
    /[A-Za-z ]+\s+need\s+\d+\s+runs?\s+in\s+\d+\s+balls?/i,
    /Need\s+\d+\s+off\s+\d+b/i,
    /[A-Za-z ]+\s+won\s+by\s+\d+\s+(?:runs?|wkts?|wickets?)/i,
    /[A-Z]{2,5}\s+won/i,
    /Match starts[^.]+/i,
    /Preview/i
  ];

  for (const pattern of usefulPatterns) {
    const titleMatch = title.match(pattern);
    if (titleMatch) return clean(titleMatch[0]);

    const detailMatch = detail.match(pattern);
    if (detailMatch) return clean(detailMatch[0]);
  }

  if (titleStatus) return titleStatus;

  if (/preview/i.test(title)) return "Preview";
  if (/won/i.test(title)) return title;
  if (/need/i.test(title)) return title;

  return clean(detail || title || "Situation not available").slice(0, 180);
}

function classifyState(status) {
  const text = clean(status).toLowerCase();

  if (
    text.includes("won") ||
    text.includes("draw") ||
    text === "complete" ||
    text.includes("completed") ||
    text.includes("no result") ||
    text.includes("abandoned")
    || /\b(?:tied|tie|cancelled|canceled)\b/.test(text)
  ) {
    return "Finished";
  }

  if (
    text.includes("preview") ||
    text.includes("match starts") ||
    text.includes("starts soon") ||
    text.includes("yet to begin")
  ) {
    return "Upcoming";
  }

  if (
    text.includes("need") ||
    text.includes("innings break") ||
    text.includes("opt to") ||
    text.includes("chose to") ||
    text.includes("elected to") ||
    text.includes("drinks") ||
    text.includes("strategic timeout") ||
    text.includes("stump") ||
    text.includes("lead by") ||
    text.includes("trail by") ||
    text.includes("lunch") ||
    text.includes("tea")
  ) {
    return "Live";
  }

  return "Unknown";
}

function extractStartISO(text) {
  const source = clean(text);
  const dated = source.match(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},?\s+\d{4}[^\d]{0,20}(\d{1,2}:\d{2})\s*GMT/i);
  if (!dated) return "";

  const datePart = source.match(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},?\s+\d{4}/i)?.[0];
  const parsed = datePart ? Date.parse(`${datePart} ${dated[1]} GMT`) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function extractStructuredText($) {
  const selectors = [
    ".cb-text-live",
    ".cb-text-complete",
    ".cb-text-preview",
    ".cb-min-inf",
    ".cb-min-bat-rw",
    ".cb-font-20",
    ".cb-font-16",
    ".cb-col",
    ".cb-scrd-itms",
    ".cbz-ui-status",
    ".cbz-ui-home-team",
    ".cbz-ui-away-team",
    ".cb-scrd-hdr-rw"
  ];

  const parts = [];

  for (const selector of selectors) {
    $(selector).each((index, element) => {
      const text = clean($(element).text());

      if (text && text.length <= 900 && !parts.includes(text)) {
        parts.push(text);
      }
    });
  }

  return clean(parts.join(" "));
}

function chooseBestScores(scores) {
  const byTeam = new Map();

  for (const score of scores || []) {
    if (!score.team || !score.score) continue;

    const key = clean(score.team).toUpperCase();
    const existing = byTeam.get(key);

    if (!existing) {
      byTeam.set(key, score);
      continue;
    }

    const currentHasOvers = Boolean(score.overs);
    const existingHasOvers = Boolean(existing.overs);
    const currentHasRR = Boolean(score.rr);
    const existingHasRR = Boolean(existing.rr);

    if (!existingHasOvers && currentHasOvers) {
      byTeam.set(key, score);
      continue;
    }

    if (!existingHasRR && currentHasRR) {
      byTeam.set(key, score);
      continue;
    }

    const currentRuns = parseInt(String(score.score).match(/\d+/)?.[0] || "0", 10);
    const existingRuns = parseInt(String(existing.score).match(/\d+/)?.[0] || "0", 10);

    // Same scoreline, but this candidate has no overs: keep the richer one. Every candidate
    // inherits the page CRR, so currentHasRR alone would let a bare "WI 93/0" displace
    // "WI 93/0 (12.4)" and drop the overs from the live score line.
    if (currentRuns === existingRuns && existingHasOvers && !currentHasOvers) continue;

    if (currentRuns >= existingRuns && (currentHasOvers || currentHasRR)) {
      byTeam.set(key, score);
    }
  }

  return Array.from(byTeam.values());
}

function extractCrr(text) {
  const match = clean(text).match(/\bCRR[:\s]*([\d.]+)/i);
  return match ? match[1] : "";
}

function extractScoresFromText(text, teams) {
  const source = clean(text);
  const scores = [];
  const crr = extractCrr(source);

  const knownShorts = teams.map(team => TEAM_SHORT[team]).filter(Boolean);
  const shorts = Array.from(new Set(knownShorts));

  for (const short of shorts) {
    const patterns = [
      new RegExp(`\\b${short}\\s+(\\d{1,3})\\s*[-/]\\s*(\\d{1,2})\\s*\\((\\d{1,3}(?:\\.\\d)?)(?:\\/20)?\\)`, "gi"),
      new RegExp(`\\b${short}\\s+(\\d{1,3})\\s*\\/\\s*(\\d{1,2})\\s*\\((\\d{1,3}(?:\\.\\d)?)(?:\\/20)?\\s*ov\\)`, "gi"),
      new RegExp(`\\b${short}\\s+(\\d{1,3})\\s*\\/\\s*(\\d{1,2})`, "gi"),
      new RegExp(`\\b${short}\\s+(\\d{1,3})\\s*-\\s*(\\d{1,2})`, "gi")
    ];

    for (const regex of patterns) {
      let match;

      while ((match = regex.exec(source)) !== null) {
        const runs = match[1];
        const wickets = match[2];
        const overs = match[3] || "";
if (!isValidScoreCandidate(runs, wickets, overs)) continue;

const score = `${runs}/${wickets}`;

scores.push({
          team: short,
          score,
          overs,
          rr: overs ? calculateRR(score, overs) : crr,
          raw: clean(match[0])
        });
      }
    }
  }

  return chooseBestScores(scores);
}

function extractCompositeScores(text, teams) {
  const source = clean(text);
  const scores = [];

  for (const team of teams) {
    const short = getTeamShort(team);
    const escaped = short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(
      new RegExp(`\\b${escaped}\\s+(\\d{1,3}(?:\\/\\d{1,2})?)(?:\\s*&\\s*(\\d{1,3}(?:\\/\\d{1,2})?))?`, "i")
    );
    if (!match) continue;

    scores.push({
      team: short,
      score: match[2] ? `${match[1]} & ${match[2]}` : match[1],
      overs: "",
      rr: "",
      raw: clean(match[0])
    });
  }

  return scores;
}

function scorecardUrlFromLiveUrl(url) {
  return String(url || "").replace("/live-cricket-scores/", "/live-cricket-scorecard/");
}

function normalizeScoreText(runs, wickets) {
  if (wickets === undefined || wickets === null || wickets === "") {
    return String(runs);
  }

  return `${runs}/${wickets}`;
}

function extractFullScorecardScores(text, teams) {
  const source = clean(text);
  const scores = [];

  for (const fullTeam of teams) {
    const shortTeam = getTeamShort(fullTeam);
    const escapedFull = fullTeam.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedShort = shortTeam.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    // These run case-insensitively, so the team token needs a guard on both sides: a bare
    // "IND" otherwise matches inside "West Indies" and the loose [^\d] gap then picks up
    // that side's score. The lookahead rejects a following letter but still allows a digit,
    // because Cricbuzz runs the name straight into the runs ("West Indies90-0 (11.1 Ov)").
    const boundary = "(?![A-Za-z])";
    const patterns = [
      new RegExp(`\\b${escapedFull}${boundary}\\s*(?:Innings)?\\s*(\\d{1,3})\\s*[-/]\\s*(\\d{1,2})\\s*\\((\\d{1,3}(?:\\.\\d)?)(?:\\/20)?\\s*Ov\\)`, "i"),
      new RegExp(`\\b${escapedShort}${boundary}\\s*(\\d{1,3})\\s*[-/]\\s*(\\d{1,2})\\s*\\((\\d{1,3}(?:\\.\\d)?)(?:\\/20)?\\s*Ov\\)`, "i"),
      new RegExp(`\\b${escapedFull}${boundary}[^\\d]{0,60}(\\d{1,3})\\s*[-/]\\s*(\\d{1,2})[^\\d]{0,20}(\\d{1,3}(?:\\.\\d)?)\\s*Ov`, "i"),
      new RegExp(`\\b${escapedShort}${boundary}[^\\d]{0,60}(\\d{1,3})\\s*[-/]\\s*(\\d{1,2})[^\\d]{0,20}(\\d{1,3}(?:\\.\\d)?)\\s*Ov`, "i")
    ];

    for (const pattern of patterns) {
      const match = source.match(pattern);

      if (match) {
        const runs = match[1];
        const wickets = match[2];
        const overs = match[3];
        const score = normalizeScoreText(runs, wickets);

        scores.push({
          team: shortTeam,
          score,
          overs,
          rr: calculateRR(score, overs),
          raw: clean(match[0])
        });

        break;
      }
    }
  }

  return chooseBestScores(scores);
}

async function fetchFinishedScorecardScores(url, teams) {
  const urlsToTry = [
    scorecardUrlFromLiveUrl(url),
    url
  ];

  for (const tryUrl of urlsToTry) {
    try {
      const html = await fetchHtml(tryUrl);
      const $ = cheerio.load(html);
      const ownPanel = extractOwnMatchPanel($);
      const embedded = extractEmbeddedMatchData(html, url);
      if (embedded) return embedded.matchInfo.matchFormat === "TEST" ? structuredTestScores(embedded) : structuredLimitedOversScores(embedded);
      if (ownPanel.text) {
        const scores = extractScoresFromText(ownPanel.text, teams);
        if (scores.length) return scores;
      }
      $("script, style, nav, header, footer").remove();
      const structuredText = extractStructuredText($);
      const bodyText = clean($("main").length ? $("main").text() : $("body").text());
      const combined = clean(`${structuredText} ${bodyText}`);

      let scores = extractFullScorecardScores(combined, teams);

      if (scores.length < teams.length) {
        const fallbackScores = extractScoresFromText(combined, teams);
        scores = chooseBestScores([...scores, ...fallbackScores]);
      }

      if (scores.length) {
        return scores;
      }
    } catch {
      // Try next URL.
    }
  }

  return [];
}

function extractCurrentBatters(text) {
  const source = clean(text);
  const battingSegment = source.match(/Follow\s+[^|]*?\([^)]*\)\s+\(([^|]*?\d+\(\d+\)[^|]*?)\)\s*\|/i)?.[1]
    || source.slice(0, 260);
  const batters = [];
  const pattern = /([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3})\s+(\d+)\((\d+)\)/g;
  let match;

  while ((match = pattern.exec(battingSegment)) !== null) {
    batters.push({
      name: clean(match[1]),
      runs: Number(match[2]),
      balls: Number(match[3])
    });
  }

  return batters.slice(0, 2);
}

function parseLiveDetails(text, scores, teams = []) {
  const source = clean(text);

  const details = {
    toss: "",
    chase: "",
    rr: "",
    requiredRR: "",
    lastFive: "",
    battingTeam: "",
    target: "",
    simpleSituation: "",
    currentBatters: []
  };


  const teamPattern = ALL_SHORTS
    .map(short => short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const tossMatch = source.match(
    new RegExp(`\\b(?:${teamPattern})\\s+(?:opt|opts|chose|choose|elected|elects)\\s+to\\s+(?:bat|bowl)\\b`, "i")
  );

  const matchShorts = teams.map(getTeamShort);
  if (tossMatch && matchShorts.some(short => tossMatch[0].toUpperCase().startsWith(short))) {
    details.toss = clean(tossMatch[0]);
  }

  const crrMatch = source.match(/\bCRR[:\s]*([\d.]+)/i);
  if (crrMatch) details.rr = crrMatch[1];

  const reqMatch = source.match(/\b(?:Required RR|REQ)[:\s]*([\d.]+)/i);
  if (reqMatch) details.requiredRR = reqMatch[1];

  const lastFiveMatch = source.match(/Last 5 overs?[:\s]+(\d+\s+runs?,?\s*\d*\s*wkts?)/i);
  if (lastFiveMatch) details.lastFive = clean(lastFiveMatch[1]);

  details.currentBatters = extractCurrentBatters(source);

  const chaseMatch = source.match(/([A-Za-z ]+)\s+need\s+(\d+)\s+runs?\s+in\s+(\d+)\s+balls?/i);
  const chaseTeamText = clean(chaseMatch?.[1]).toLowerCase();
  const chaseBelongsToMatch = teams.some(team => {
    const full = clean(team).toLowerCase();
    const short = getTeamShort(team).toLowerCase();
    return chaseTeamText.includes(full) || chaseTeamText.includes(short);
  });
  if (chaseMatch && chaseBelongsToMatch) {
    details.chase = `${clean(chaseMatch[1])} need ${chaseMatch[2]} runs in ${chaseMatch[3]} balls`;
    details.simpleSituation = details.chase;
  }

  if (scores.length) {
    const latestScore = scores[scores.length - 1];
    details.rr = latestScore.rr || calculateRR(latestScore.score, latestScore.overs);
  }

  if (!details.requiredRR && scores.length <= 1) {
    details.requiredRR = "First innings";
  }

  if (!details.simpleSituation && details.toss) {
    details.simpleSituation = details.toss;
  }

  if (!details.simpleSituation) {
    details.simpleSituation = source.slice(0, 180);
  }

  return details;
}

async function fetchMatchDetail(url, teams, stateHint) {
  try {
    let html = await fetchHtml(url, 18000);
    const $ = cheerio.load(html);
    const schemaStart = String(html).match(/"startDate"\s*:\s*"([^"]+)"/i)?.[1] || "";

    const ownPanel = extractOwnMatchPanel($);
    const structuredText = ownPanel.status || ownPanel.text;
    const bodyText = ownPanel.text;
    const metaDescription = clean($("meta[name='description']").attr("content"));
    const combinedText = bodyText || metaDescription;
    let embedded = extractEmbeddedMatchData(html, url);
    if (!embedded && /(?:^|[-/])test(?:[-/]|$)/i.test(url)) {
      try {
        const scorecardHtml = await fetchHtml(scorecardUrlFromLiveUrl(url), 18000);
        embedded = extractEmbeddedMatchData(scorecardHtml, url);
      } catch {
        // Keep the text fallback when Cricbuzz withholds its structured scorecard.
      }
    }
    const structuredTest = embedded?.matchInfo?.matchFormat === "TEST";

    const regularScores = extractScoresFromText(combinedText, teams);
    const compositeScores = /(?:^|[-/])test(?:[-/]|$)/i.test(url)
      ? extractCompositeScores(combinedText, teams)
      : [];
    for (const composite of compositeScores) {
      const current = regularScores.find(score => score.team === composite.team && score.overs);
      if (!current) continue;
      composite.overs = current.overs;
      const currentInnings = String(composite.score).split("&").pop().trim();
      composite.rr = calculateRR(currentInnings, current.overs);
    }
    let scores = chooseBestScores([
      ...compositeScores,
      ...regularScores
    ]);
    if (embedded) scores = structuredTest ? structuredTestScores(embedded) : structuredLimitedOversScores(embedded);

    // "won" alone also fires on "India won the toss", sending live matches down the
    // finished-scorecard path; match a result phrase instead.
    const needsScorecard = scores.length < teams.length || scores.some(score => !score.overs);
    if (!embedded && needsScorecard && (stateHint === "Finished" || /\bwon by\b|\bmatch drawn\b|\bmatch tied\b|\bwon the match\b/i.test(ownPanel.status || ""))) {
      const finishedScores = await fetchFinishedScorecardScores(url, teams);

      if (finishedScores.length) {
        scores = chooseBestScores([...scores, ...finishedScores]);
      }
    }

    const liveDetails = parseLiveDetails(combinedText, scores, teams);
    liveDetails.currentBatters = extractCurrentBatters(metaDescription);
    const currentScore = scores.find(score => score.isCurrent);
    if (currentScore) liveDetails.battingTeam = currentScore.team;
    if (structuredTest) {
      const current = scores.find(score => score.isCurrent);
      const wickets = parseInt(current?.score?.split("&").pop().match(/\/(\d+)/)?.[1] || "0", 10);
      liveDetails.rr = bodyText.match(/\bCRR:?\s*([\d.]+)/i)?.[1] || current?.rr || "";
      liveDetails.battingTeam = current?.team || "";
      liveDetails.wicketsLeft = Math.max(10 - wickets, 0);
      liveDetails.oversLeftToday = bodyText.match(/Ovs Left:\s*([\d.]+)/i)?.[1] || "";
      liveDetails.daySession = clean(embedded.matchInfo.status).split(" - ")[0] || "";
      liveDetails.venue = [embedded.matchInfo.venueInfo?.ground, embedded.matchInfo.venueInfo?.city].filter(Boolean).join(", ");
    }
    const structuredStatus = clean(embedded?.matchInfo?.status) || ownPanel.status;
    const result = extractOwnResult(structuredStatus, teams);
    const playerOfMatch = extractPlayersOfMatch(html);

    return {
      detailText: structuredText,
      rawText: combinedText.slice(0, 2500),
      scores,
      liveDetails,
      result,
      playerOfMatch,
      structuredStatus,
      matchFormat: embedded?.matchInfo?.matchFormat || "",
      endISO: structuredTest && Number.isFinite(Number(embedded.matchInfo.endDate))
        ? new Date(Number(embedded.matchInfo.endDate)).toISOString()
        : "",
      startISO: structuredTest && Number.isFinite(Number(embedded.matchInfo.startDate))
        ? new Date(Number(embedded.matchInfo.startDate)).toISOString()
        : schemaStart && Number.isFinite(Date.parse(schemaStart))
          ? new Date(schemaStart).toISOString()
          : ""
    };
  } catch {
    return {
      detailText: "",
      rawText: "",
      scores: [],
      liveDetails: {},
      result: "",
      playerOfMatch: "",
      structuredStatus: "",
      startISO: ""
    };
  }
}

async function scrapeWomensT20WorldCupBase() {
  const map = new Map();
  const listUrls = [
    "https://www.cricbuzz.com/cricket-match/live-scores",
    "https://www.cricbuzz.com/cricket-match/live-scores/recent-matches",
    "https://www.cricbuzz.com/cricket-match/live-scores/upcoming-matches"
  ];

  for (const listUrl of listUrls) {
    let $, html;
    try {
      html = await fetchHtml(listUrl);
      $ = cheerio.load(html);
    } catch {
      continue;
    }

    $("a[href*='/live-cricket-scores/']").each((index, element) => {
      const link = $(element);
      const href = link.attr("href") || "";
      if (!href) return;

      const fullUrl = href.startsWith("http") ? href : `https://www.cricbuzz.com${href}`;
      const slug = getSlug(fullUrl);
      const teams = parseTeams(slug);
      const category = getMatchCategory(slug, teams);
      if (!category) return;

      const id = getMatchId(fullUrl);
      const titleText = clean(link.attr("title") || link.text());
      const titleState = classifyState(extractStatus(titleText, ""));
      const stateHint = titleState !== "Unknown"
        ? titleState
        : listUrl.includes("recent-matches")
          ? "Finished"
          : listUrl.includes("upcoming-matches")
            ? "Upcoming"
            : "";
      const embedded = extractEmbeddedMatchData(html, fullUrl);
      if (!map.has(id)) {
        map.set(id, { id, url: fullUrl, slug, teams, titleText, stateHint, category, embedded });
      } else if (stateHint && !map.get(id).stateHint) {
        map.get(id).stateHint = stateHint;
      }
    });
  }

  return Array.from(map.values());
}

async function scrapeWomensT20WorldCup() {
  const verificationPromise = getEspnIndiaResults().catch(() => ({ matches: [], checks: [] }));
  const baseMatches = await scrapeWomensT20WorldCupBase();
  const categories = [INDIA_CATEGORY, ENG_NZ_CATEGORY, INDIA_WOMEN_CATEGORY, WOMENS_CATEGORY];
  const isEnglandNewZealandItem = item => {
    const teams = (item.teams || []).map(team => String(team || "").toLowerCase().replace(/\s+women$/, "").trim());
    return teams.includes("england") && teams.includes("new zealand");
  };
  const candidates = categories.flatMap(category => {
    const categoryMatches = baseMatches.filter(item => item.category === category);
    if (category === WOMENS_CATEGORY) {
      const numberOf = item => Number(String(item.slug).match(/(?:^|-)(\d{1,3})(?:st|nd|rd|th)-match/i)?.[1] || 0);
      const indiaWomenMatches = categoryMatches.filter(item => item.teams.includes("India Women"));
      const liveSort = (a, b) => (isEnglandNewZealandItem(a) ? 0 : 1) - (isEnglandNewZealandItem(b) ? 0 : 1) || numberOf(a) - numberOf(b);
      return [
        ...categoryMatches.filter(item => item.stateHint === "Live").sort(liveSort).slice(0, 3),
        ...categoryMatches.filter(item => !item.stateHint).sort((a, b) => numberOf(a) - numberOf(b)).slice(0, 3),
        ...categoryMatches.filter(item => item.stateHint === "Finished").sort((a, b) => numberOf(b) - numberOf(a)).slice(0, 2),
        ...categoryMatches.filter(item => item.stateHint === "Upcoming").sort((a, b) => numberOf(a) - numberOf(b)).slice(0, 3),
        ...indiaWomenMatches.filter(item => item.stateHint === "Finished").sort((a, b) => numberOf(b) - numberOf(a)).slice(0, 2),
        ...indiaWomenMatches.filter(item => item.stateHint === "Upcoming").sort((a, b) => numberOf(a) - numberOf(b)).slice(0, 1),
        ...indiaWomenMatches.filter(item => !item.stateHint).sort((a, b) => numberOf(a) - numberOf(b)).slice(0, 1)
      ];
    }
    const liveSort = (a, b) => (isEnglandNewZealandItem(a) ? 0 : 1) - (isEnglandNewZealandItem(b) ? 0 : 1);
    return [
      ...categoryMatches.filter(item => item.stateHint === "Live").sort(liveSort).slice(0, 3),
      ...categoryMatches.filter(item => !item.stateHint).slice(0, 3),
      ...categoryMatches.filter(item => item.stateHint === "Finished").slice(0, 2),
      ...categoryMatches.filter(item => item.stateHint === "Upcoming").slice(0, 2)
    ];
  }).filter((item, index, list) =>
    list.findIndex(other => String(other.id) === String(item.id)) === index
  );

  const matches = await Promise.all(candidates.map(async item => {
    const preliminaryStatus = extractStatus(item.titleText, "");
    const preliminaryState = classifyState(preliminaryStatus) === "Unknown"
      ? item.stateHint || "Unknown"
      : classifyState(preliminaryStatus);

    const detail = await fetchMatchDetail(item.url, item.teams, preliminaryState);

    const embeddedTest = item.embedded?.matchInfo?.matchFormat === "TEST";
    if (embeddedTest) {
      const structuredScores = structuredTestScores(item.embedded);
      if (structuredScores.length) detail.scores = structuredScores;
      const current = structuredScores.find(score => score.isCurrent);
      const wickets = parseInt(current?.score?.split("&").pop().match(/\/(\d+)/)?.[1] || "0", 10);
      detail.liveDetails = {
        ...detail.liveDetails,
        rr: detail.liveDetails?.rr || current?.rr || "",
        battingTeam: current?.team || "",
        wicketsLeft: Math.max(10 - wickets, 0),
        daySession: clean(item.embedded.matchInfo.status).split(" - ")[0] || "",
        venue: [item.embedded.matchInfo.venueInfo?.ground, item.embedded.matchInfo.venueInfo?.city].filter(Boolean).join(", ")
      };
    }

    let status = detail.result || (embeddedTest ? clean(item.embedded.matchInfo.status) : detail.structuredStatus) || extractStatus(item.titleText, detail.detailText);
    let state = classifyState(status);
    if (state === "Unknown" && item.stateHint) state = item.stateHint;
    const embeddedStart = embeddedTest && Number.isFinite(Number(item.embedded.matchInfo.startDate))
      ? new Date(Number(item.embedded.matchInfo.startDate)).toISOString()
      : "";
    const startISO = detail.startISO || embeddedStart || extractStartISO(`${item.titleText} ${detail.detailText} ${detail.rawText}`);
    const futureStart = startISO && Date.parse(startISO) > Date.now() + 15 * 60 * 1000;
    if (futureStart && state === "Finished") {
      state = "Upcoming";
      status = /preview/i.test(`${item.titleText} ${detail.detailText}`) ? "Preview" : `Starts ${startISO.slice(0, 10)}`;
      detail.scores = [];
    }

    let finalScores = detail.scores;

    if (state === "Finished" && !/no result|abandon|cancel/i.test(status) && finalScores.length < item.teams.length) {
      const scorecardScores = await fetchFinishedScorecardScores(item.url, item.teams);
      finalScores = chooseBestScores([...finalScores, ...scorecardScores]);
    }

    const resultPending = state === "Finished" && !resultSignature(status, item.teams);
    if (resultPending) {
      state = "Unknown";
      status = "Result awaiting verification";
    }

    if (state === "Live" && item.category === WOMENS_CATEGORY) {
      status = deriveT20ChaseStatus(finalScores) || status;
    }
    if (state === "Live" && (item.category === ENG_NZ_CATEGORY || fixtureFormatKey({ ...item, matchFormat: detail.matchFormat }) === "test") && !embeddedTest && !detail.structuredStatus) {
      const testContext = deriveTestContext(finalScores, item.teams);
      if (testContext) {
        const atStumps = /stump/i.test(status);
        status = testContext.status;
        detail.liveDetails = {
          ...detail.liveDetails,
          battingTeam: testContext.battingTeam,
          target: testContext.target,
          wicketsLeft: testContext.wicketsLeft,
          daySession: atStumps ? "Stumps" : detail.liveDetails?.daySession || "Test Match"
        };
      } else {
        status = deriveTestLeadStatus(finalScores) || status;
      }
    }

    const matchScore =
      finalScores.length > 0
        ? finalScores
            .map(score => `${score.team} ${score.score}${score.overs ? ` (${score.overs} ov)` : ""}`)
            .join(" | ")
        : "Score not available";

    return {
      id: item.id,
      name: getMatchName(item.teams, item.slug),
      matchFormat: detail.matchFormat || (fixtureFormatKey(item) === "odi" ? "ODI" : fixtureFormatKey(item) === "test" ? "TEST" : /t20|asian-games/i.test(item.url) ? "T20I" : ""),
      teams: item.teams,
      category: item.category,
      state,
      resultPending,
      status,
      startISO,
      endISO: detail.endISO || "",
      url: item.url,
      source: "Cricbuzz",
      score: matchScore,
      scores: finalScores,
      playerOfMatch: detail.playerOfMatch || "",
      liveDetails: detail.liveDetails,
      liveScorecard: null,
      rawText: detail.rawText
    };
  }));

  const scheduledIndiaMatches = INDIA_FUTURE_FIXTURES
    .filter(fixture => !hasSameScheduledMatch(matches, fixture, INDIA_CATEGORY))
    .map(fixture => scheduleFixtureToMatch(fixture, INDIA_CATEGORY));

  const resultIndiaMatches = INDIA_RESULT_FIXTURES
    .map(fixture => ({
      ...fixture,
      name: `${fixture.teams[0]} vs ${fixture.teams[1]}`,
      category: INDIA_CATEGORY,
      source: fixture.verifiedAt ? "Local verified result" : "Local result copy",
      liveDetails: { venue: fixture.venue || "" },
      liveScorecard: null,
      rawText: fixture.status
    }));

  const scheduledTestMatches = TEST_CHAMPIONSHIP_FIXTURES
    .filter(fixture => !matches.some(match => {
      if (match.category !== ENG_NZ_CATEGORY) return false;
      const sameTeams = [...(match.teams || [])].sort().join("|") === [...fixture.teams].sort().join("|");
      const sameDate = match.startISO && match.startISO.slice(0, 10) === fixture.startISO.slice(0, 10);
      return sameTeams && sameDate;
    }))
    .map(fixture => scheduleFixtureToMatch(fixture, ENG_NZ_CATEGORY));

  const resultTestMatches = TEST_RESULT_FIXTURES
    .map(fixture => ({
      ...fixture,
      name: `${fixture.teams[0]} vs ${fixture.teams[1]}`,
      category: ENG_NZ_CATEGORY,
      source: "Local verified result",
      liveDetails: { venue: fixture.venue },
      liveScorecard: null,
      rawText: fixture.status
    }));

  const scheduledWomensMatches = WOMENS_FUTURE_FIXTURES
    .filter(fixture => !hasSameScheduledMatch(matches, fixture, WOMENS_CATEGORY))
    .map(fixture => scheduleFixtureToMatch(fixture, WOMENS_CATEGORY));

  const resultWomensMatches = WOMENS_RESULT_FIXTURES
    .filter(fixture => !matches.some(match => {
      if (match.category !== WOMENS_CATEGORY) return false;
      const sameTeams = [...(match.teams || [])].sort().join("|") === [...fixture.teams].sort().join("|");
      const sameDate = match.startISO && match.startISO.slice(0, 10) === fixture.startISO.slice(0, 10);
      return sameTeams && sameDate;
    }))
    .map(fixture => ({
      ...fixture,
      name: `${fixture.teams[0]} vs ${fixture.teams[1]}`,
      category: WOMENS_CATEGORY,
      source: "Local result copy",
      liveDetails: { venue: fixture.venue },
      liveScorecard: null,
      rawText: fixture.status
    }));

  const indiaTestsInWtc = matches.filter(match => match.category === INDIA_CATEGORY && fixtureFormatKey(match) === "test")
    .map(match => ({ ...match, category: ENG_NZ_CATEGORY }));
  const wtcTestsInIndia = [...scheduledTestMatches, ...resultTestMatches].filter(match => match.teams.includes("India"))
    .map(match => ({ ...match, category: INDIA_CATEGORY }));
  const scheduledIndiaWomenMatches = INDIA_WOMEN_FUTURE_FIXTURES
    .filter(fixture => !hasSameScheduledMatch(matches, fixture, INDIA_WOMEN_CATEGORY))
    .map(fixture => scheduleFixtureToMatch(fixture, INDIA_WOMEN_CATEGORY));
  const resultIndiaWomenMatches = INDIA_WOMEN_RESULT_FIXTURES.map(fixture => ({
    ...fixture, name: getMatchName(fixture.teams), category: INDIA_WOMEN_CATEGORY,
    source: "Local verified result", liveDetails: { venue: fixture.venue }, rawText: fixture.status
  }));
  const worldCupInIndiaWomen = [...matches, ...scheduledWomensMatches, ...resultWomensMatches]
    .filter(match => match.category === WOMENS_CATEGORY && match.teams.includes("India Women") && isInternationalMatch(match))
    .map(match => ({ ...match, matchFormat: match.matchFormat || "T20I", category: INDIA_WOMEN_CATEGORY }));
  const enrichIndiaWomenMatch = match => {
    if (match.category !== INDIA_WOMEN_CATEGORY) return match;
    const fixture = [...INDIA_WOMEN_FUTURE_FIXTURES, ...INDIA_WOMEN_RESULT_FIXTURES]
      .find(fixture => hasSameScheduledMatch([match], fixture, INDIA_WOMEN_CATEGORY));
    return fixture ? { ...match, matchNo: fixture.matchNo, scheduledDays: fixture.scheduledDays } : match;
  };
  const verification = await verificationPromise;
  const combined = [...matches, ...scheduledIndiaMatches, ...resultIndiaMatches, ...scheduledTestMatches, ...resultTestMatches, ...indiaTestsInWtc, ...wtcTestsInIndia, ...scheduledWomensMatches, ...resultWomensMatches,
    ...scheduledIndiaWomenMatches, ...resultIndiaWomenMatches, ...worldCupInIndiaWomen].map(enrichIndiaWomenMatch);
  return dedupeDashboardMatches(crossCheckEspnResults(combined, verification)).sort((a, b) => {
    const rank = { Live: 1, Upcoming: 2, Finished: 3, Unknown: 4 };
    return (rank[a.state] || 9) - (rank[b.state] || 9);
  });
}

function matchOrdinalFromText(match) {
  const text = `${match?.matchNo || ""} ${match?.url || ""} ${match?.rawText || ""} ${match?.name || ""}`;
  const found = String(text).match(/(\d+)(?:st|nd|rd|th)[-\s]*match/i)
    || String(text).match(/\b(\d{1,3})(?:st|nd|rd|th)?\s+(?:t20i|odi|test|match)\b/i);
  const number = Number(found?.[1]);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function fixtureFormatKey(match) {
  for (const value of [match?.matchFormat, match?.format, match?.matchNo, match?.url, match?.name]) {
    const text = String(value || "").toLowerCase();
    if (/\bodi\b/.test(text)) return "odi";
    if (/\bt20i?\b/.test(text)) return "t20i";
    if (/\btest\b/.test(text)) return "test";
  }
  return "match";
}

function dedupeDashboardMatches(list) {
  const byKey = new Map();
  const stateRank = { Live: 4, Finished: 3, Upcoming: 2, Unknown: 1 };
  const scoreMatch = match => {
    const hasStart = Date.parse(match?.startISO || "") ? 1 : 0;
    const hasScore = Array.isArray(match?.scores) && match.scores.length ? 1 : 0;
    const source = String(match?.source || "");
    const isVerified = /local verified result/i.test(source) ? 1 : 0;
    const isPending = /local schedule pending result/i.test(source) ? 1 : 0;
    const isLocal = /local/i.test(source) ? 1 : 0;
    const checkedResult = match?.verification?.status === "verified" ? 10000 : 0;
    return checkedResult + (stateRank[match?.state] || 0) * 1000 + isVerified * 200 + hasStart * 100 + hasScore * 20 + isLocal - isPending * 50;
  };

  for (const match of list) {
    const teams = [...(match?.teams || [])].map(String).sort().join("|");
    if (!teams) continue;
    const ordinal = matchOrdinalFromText(match);
    const date = String(match?.startISO || "").slice(0, 10);
    const forceDateKey = /local (?:schedule pending result|result copy|verified result)/i.test(String(match?.source || ""))
      || match?.category === INDIA_CATEGORY
      || match?.category === INDIA_WOMEN_CATEGORY
      || match?.category === ENG_NZ_CATEGORY;
    const stage = !forceDateKey && ordinal ? `${ordinal}-${fixtureFormatKey(match)}` : `${date || String(match?.id || match?.name || "")}-${fixtureFormatKey(match)}`;
    const key = `${match?.category || ""}|${teams}|${stage}`;
    const previous = byKey.get(key);
    if (!previous || scoreMatch(match) > scoreMatch(previous)) byKey.set(key, match);
  }

  return [...byKey.values()];
}

async function getCachedMatches() {
  const now = Date.now();
  if (matchCache.data && now - matchCache.fetchedAt < CACHE_TTL_MS) {
    return { data: matchCache.data, cached: true };
  }

  if (!matchFetchPromise) {
    matchFetchPromise = scrapeWomensT20WorldCup()
      .then(data => {
        matchCache = { data, fetchedAt: Date.now() };
        return data;
      })
      .finally(() => {
        matchFetchPromise = null;
      });
  }

  if (matchCache.data) {
    matchFetchPromise.catch(() => {});
    return { data: matchCache.data, cached: true, stale: true };
  }

  return { data: await matchFetchPromise, cached: false };
}

async function sendCricketDashboardMatches(res) {
  try {
    const { data, cached, stale } = await getCachedMatches();

    res.json({
      status: "success",
      fetchedAt: new Date(matchCache.fetchedAt).toISOString(),
      servedAt: new Date().toISOString(),
      cached,
      stale: Boolean(stale),
      data,
      meta: {
        resultVerification: [...espnResultCache.values()].map(({ matches, ...entry }) => entry),
        total: data.length,
        womensT20WorldCup: data.length,
        live: data.filter(match => match.state === "Live").length,
        upcoming: data.filter(match => match.state === "Upcoming").length,
        finished: data.filter(match => match.state === "Finished").length,
        unknown: data.filter(match => match.state === "Unknown").length
      }
    });
  } catch (error) {
    res.status(500).json({
      status: "error",
      error: error.message || "Failed to fetch cricket dashboard matches"
    });
  }
}

app.get("/api/cricket-dashboard-matches", async (req, res) => {
  await sendCricketDashboardMatches(res);
});

app.get("/api/womens-t20-world-cup", async (req, res) => {
  await sendCricketDashboardMatches(res);
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    app: "Vipul AI Dashboard",
    port: PORT,
    routes: ["/api/cricket-dashboard-matches", "/api/health"]
  });
});

app.get("/", (req, res) => {
  res.redirect("/cricket-dashboard.html");
});

app.get("/womens-world-cup.html", (req, res) => {
  res.redirect("/cricket-dashboard.html");
});



app.get("/api/test-cricapi", async (req, res) => {
  try {
    const response = await axios.get("https://api.cricapi.com/v1/currentMatches", {
      params: {
        apikey: process.env.CRICAPI_KEY,
        offset: 0
      }
    });

    res.json(response.data);
  } catch (error) {
    res.status(500).json({
      error: error.message,
      details: error.response?.data || null
    });
  }
});




app.get("/api/test-entitysport", async (req, res) => {
  try {
    const response = await axios.get("https://restapi.entitysport.com/v2/matches/", {
      params: {
        token: process.env.ENTITYSPORT_TOKEN
      }
    });

    res.json(response.data);
  } catch (error) {
    res.status(500).json({
      error: error.message,
      details: error.response?.data || null
    });
  }
});



app.listen(PORT, () => {
  console.log(`Vipul AI Dashboard running at http://localhost:${PORT}`);
});

