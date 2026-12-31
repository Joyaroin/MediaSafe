/**
 * TMDB's answers for browser tests, preloaded into the server `playwright.config.ts` starts
 * (`node --import`). The server makes those requests itself, so a browser route never sees
 * them.
 *
 * It answers where to watch for every film and show, and everything about a title whose id
 * is `FAKE_IDS` or more, which is made up. Every other request goes where it was going.
 *
 * A test says what its own title's answers hold, and what happens to each read, with
 * `fake-title.ts`: it writes `.tmdb/<id>.json`, which is read here on every request. With
 * no such file, where to watch is nowhere, and a made-up title's other answers are full
 * ones. Each read of an id with a file is noted in `.tmdb/<id>.asked`.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `fake-title.ts` has the same two. */
const FAKE_IDS = 1_900_000_000;
const DIRECTORY = fileURLToPath(new URL("../.tmdb/", import.meta.url));

/** The end of each path, by the name a test gives its read. */
const READS = { "": "details", "/credits": "credits", "/watch/providers": "providers" };

const LONG_WORD = "Wolfeschlegelsteinhausenbergerdorffvoralternwaren";

const cast = [
  [`${LONG_WORD} Bartholomew`, `The ${LONG_WORD} of the second act`, "/e2e-face-0.jpg"],
  ["Helena Missing Photo", "Marla", "/e2e-404-face.jpg"],
  ["Meat Loaf", "Bob", null],
  ["Jared Leto", "Angel Face", "/e2e-abort-face.jpg"],
  ["Zach Grenier", "Richard", "/e2e-face-4.jpg"],
  ["Eion Bailey", null, "/e2e-face-5.jpg"],
  ["Christina Cabot", "Group leader", "/e2e-face-6.jpg"],
  ["David Andrews", "Thomas", "/e2e-face-7.jpg"],
].map(([name, character, profile_path], order) => ({
  id: order + 1,
  order,
  name,
  character,
  profile_path,
}));

const crew = [
  { id: 100, name: "David Fincher", job: "Director" },
  { id: 101, name: `${LONG_WORD}${LONG_WORD}`, job: "Writer" },
];

const provider = ([provider_name, logo_path], at) => ({
  provider_id: at + 1,
  provider_name,
  logo_path,
});

/** Eight services, none a plan or a reseller of another: `services: n` is the first `n`. */
const SERVICES = [
  ["Netflix", "/e2e-netflix.jpg"],
  ["Crave", "/e2e-404-crave.jpg"],
  [`${LONG_WORD}${LONG_WORD} Plus`, null],
  ["Tubi TV", "/e2e-tubi.jpg"],
  ["Hoopla", "/e2e-404-hoopla.jpg"],
  ["Disney Plus", "/e2e-disney.jpg"],
  ["Kanopy", "/e2e-kanopy.jpg"],
  ["Criterion Channel", "/e2e-criterion.jpg"],
];

/** What a test that chose no number gets: five services, and a plan of one of them. */
const USUAL_SERVICES = [
  SERVICES[0],
  ["Netflix Standard with Ads", "/e2e-netflix-ads.jpg"],
  ...SERVICES.slice(1, 5),
];

const RENT = [{ provider_id: 101, provider_name: "Apple TV", logo_path: "/e2e-appletv.jpg" }];
const BUY = [{ provider_id: 102, provider_name: "Google Play Movies", logo_path: "/e2e-play.jpg" }];

const GENRES = ["Drama", "Crime", "Mystery", "Science Fiction & Fantasy", "Thriller"].map(
  (name, at) => ({ id: at + 1, name }),
);

function details(kind, id, choices) {
  const shared = {
    id,
    overview: choices.synopsis === false ? "" : `A ${kind} the fixture made up.`,
    genres: GENRES.slice(0, choices.genres ?? 2),
    poster_path: "/e2e-poster.jpg",
    backdrop_path: choices.backdrop === false ? null : "/e2e-backdrop.jpg",
  };
  const name = `Stand-in ${kind} ${id}`;
  return kind === "film"
    ? { ...shared, title: name, release_date: "2024-01-01", runtime: 139 }
    : { ...shared, name, first_air_date: "2024-01-01", in_production: true };
}

function providers(choices) {
  const region = {};
  const flatrate = (
    choices.services === undefined ? USUAL_SERVICES : SERVICES.slice(0, choices.services)
  ).map(provider);
  if (flatrate.length > 0) region.flatrate = flatrate;
  if (choices.rent) region.rent = RENT;
  if (choices.buy) region.buy = BUY;
  return { results: Object.keys(region).length > 0 ? { CA: region } : {} };
}

const choicesFile = (id) => `${DIRECTORY}${id}.json`;

/** `null` once the test is over, or where no test chose anything. */
function choicesFor(id) {
  return existsSync(choicesFile(id)) ? JSON.parse(readFileSync(choicesFile(id), "utf8")) : null;
}

/** Until the test lets this read go, or ends. */
function letGo(id, read) {
  return new Promise((done, fail) => {
    const look = () => {
      try {
        const choices = choicesFor(id);
        if (choices === null || choices.released.includes(read)) done();
        else setTimeout(look, 20);
      } catch (error) {
        fail(error);
      }
    };
    look();
  });
}

/** No answer at all: only the server's own time limit ends it. */
function never(signal) {
  return new Promise((_, fail) => {
    if (signal?.aborted) fail(signal.reason);
    signal?.addEventListener("abort", () => fail(signal.reason));
  });
}

const failedOnce = new Set();

async function answer(kind, id, rest, signal) {
  if (rest === "/recommendations") return Response.json({ results: [] });
  if (!Object.hasOwn(READS, rest)) return new Response("{}", { status: 404 });
  const read = READS[rest];

  const chosen = choicesFor(id);
  if (chosen !== null) appendFileSync(`${DIRECTORY}${id}.asked`, `${read}\n`);
  const choices = chosen ?? {};
  const fate = choices[read];

  if (fate === "never") return never(signal);
  // Not ended by `signal`, so a held read waits for the test and not for the clock.
  if (fate === "held" || fate === "held then fails") await letGo(id, read);
  const fails = fate === "fails" || fate === "held then fails";
  if (fails || (fate === "fails once" && !failedOnce.has(`${id}${rest}`))) {
    failedOnce.add(`${id}${rest}`);
    return new Response("{}", { status: 500 });
  }

  if (read === "credits") {
    return Response.json({
      cast: choices.cast === false ? [] : cast,
      crew: choices.crew === false ? [] : crew,
    });
  }
  if (read === "providers") {
    // Nowhere for a title no test made: it may be a real one, or nobody's.
    return Response.json(chosen === null ? { results: {} } : providers(choices));
  }
  return Response.json(details(kind, id, choices));
}

const real = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const title =
    url.host === "api.themoviedb.org" && url.pathname.match(/^\/3\/(movie|tv)\/(\d+)(\/.*)?$/);
  const passOn = !title || (Number(title[2]) < FAKE_IDS && title[3] !== "/watch/providers");
  if (passOn) return real(input, init);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  return answer(title[1] === "movie" ? "film" : "show", Number(title[2]), title[3] ?? "", signal);
};
