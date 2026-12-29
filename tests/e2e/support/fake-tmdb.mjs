/**
 * TMDB's answers for the titles `title-credits.spec.ts` seeds, preloaded into the server
 * `playwright.config.ts` starts (`node --import`). The server makes those requests itself,
 * so a browser route never sees them. Every other request goes where it was going.
 *
 * A film's id in this range is `FAKE_IDS + scenario * 1_000_000 + n`, and the scenario
 * says which request fails once:
 *
 *   0  none
 *   1  the credits
 *   2  the watch providers
 */
const FAKE_IDS = 1_900_000_000;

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

const flatrate = [
  ["Netflix", "/e2e-netflix.jpg"],
  ["Netflix Standard with Ads", "/e2e-netflix-ads.jpg"],
  ["Crave", "/e2e-404-crave.jpg"],
  [`${LONG_WORD}${LONG_WORD} Plus`, null],
  ["Tubi TV", "/e2e-tubi.jpg"],
  ["Hoopla", "/e2e-404-hoopla.jpg"],
].map(([provider_name, logo_path], at) => ({ provider_id: at + 1, provider_name, logo_path }));

const crew = [
  { id: 100, name: "David Fincher", job: "Director" },
  { id: 101, name: `${LONG_WORD}${LONG_WORD}`, job: "Writer" },
];

const failedOnce = new Set();

function answer(id, rest) {
  const scenario = Math.floor((id - FAKE_IDS) / 1_000_000);
  const failing = scenario === 1 ? "/credits" : scenario === 2 ? "/watch/providers" : null;
  if (rest === failing && !failedOnce.has(id)) {
    failedOnce.add(id);
    return new Response("{}", { status: 500 });
  }

  if (rest === "/credits") {
    return Response.json({ cast, crew });
  }
  if (rest === "/watch/providers") return Response.json({ results: { CA: { flatrate } } });
  return Response.json({ overview: "A film the fixture made up." });
}

const real = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const film = url.host === "api.themoviedb.org" && url.pathname.match(/^\/3\/movie\/(\d+)(\/.*)?$/);
  if (!film || Number(film[1]) < FAKE_IDS) return real(input, init);
  return answer(Number(film[1]), film[2] ?? "");
};
