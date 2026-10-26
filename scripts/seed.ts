/**
 * Fills the LOCAL dev database and image bucket with sample data:
 * posts in every state, images, inline and post-level comment threads,
 * an orphaned ("earlier") comment, reactions, read state, subscribers and
 * a pending comment digest.
 *
 *   npm run seed
 *
 * Authors come from ALLOWED_EMAILS (env var, else .dev.vars); names from
 * SEED_NAMES (default "Bibek,Mat"). Safe to re-run: rows have fixed ids and
 * are replaced. Never touches the remote database.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeAnchor, toMarkdown, toPlainText, type DocNode, type Mark } from "../src/shared/content";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORK = path.join(ROOT, ".wrangler", "seed");
mkdirSync(WORK, { recursive: true });

// ---- Doc builders ------------------------------------------------------------

/** Inline text with **bold**, _italic_, ~~strike~~ and [links](url). */
function inline(src: string): DocNode[] {
  const out: DocNode[] = [];
  const re = /\*\*(.+?)\*\*|_(.+?)_|~~(.+?)~~|\[(.+?)\]\((.+?)\)/g;
  let last = 0;
  const text = (t: string, marks?: Mark[]) => out.push({ type: "text", text: t, ...(marks ? { marks } : {}) });
  for (const m of src.matchAll(re)) {
    if (m.index! > last) text(src.slice(last, m.index));
    if (m[1]) text(m[1], [{ type: "bold" }]);
    else if (m[2]) text(m[2], [{ type: "italic" }]);
    else if (m[3]) text(m[3], [{ type: "strike" }]);
    else text(m[4], [{ type: "link", attrs: { href: m[5] } }]);
    last = m.index! + m[0].length;
  }
  if (last < src.length) text(src.slice(last));
  return out;
}

const p = (s: string): DocNode => ({ type: "paragraph", content: inline(s) });
const h = (level: 2 | 3, s: string): DocNode => ({ type: "heading", attrs: { level }, content: inline(s) });
const quote = (...paras: string[]): DocNode => ({ type: "blockquote", content: paras.map(p) });
const ul = (...items: string[]): DocNode => ({ type: "bulletList", content: items.map((i) => ({ type: "listItem", content: [p(i)] })) });
const ol = (...items: string[]): DocNode => ({ type: "orderedList", attrs: { start: 1 }, content: items.map((i) => ({ type: "listItem", content: [p(i)] })) });
const code = (s: string): DocNode => ({ type: "codeBlock", attrs: { language: null }, content: [{ type: "text", text: s }] });
const hr: DocNode = { type: "horizontalRule" };

type SeedImage = { id: string; recipe: string[]; width: number; height: number };

/** Deterministic pseudo-random numbers, so re-seeding draws the same pictures. */
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Film grain and a soft vignette make flat drawings read more like photos. */
const FINISH = ["-attenuate", "0.35", "+noise", "Gaussian", "-blur", "0x0.6", "(", "+clone", "-fill", "black", "-colorize", "100", "-fill", "white", "-draw", "VIGNETTE", "-blur", "0x120", ")", "-compose", "multiply", "-composite"];

function finish(w: number, h: number): string[] {
  return FINISH.map((a) => (a === "VIGNETTE" ? `ellipse ${w / 2},${h / 2} ${w * 0.62},${h * 0.62} 0,360` : a));
}

function circles(r: () => number, n: number, w: number, h: number, colors: string[], min: number, max: number, top = 0): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round(r() * w), y = Math.round(top + r() * h), rad = Math.round(min + r() * (max - min));
    out.push("-fill", colors[Math.floor(r() * colors.length)], "-draw", `circle ${x},${y} ${x + rad},${y}`);
  }
  return out;
}

function market(): string[] {
  const w = 1600, h = 1067, r = rng(7);
  const peaches = ["#f4a259", "#f28f5c", "#e9765b", "#f6bd60", "#e76f51", "#f7b267"];
  return ["xc:#5b4636", "-fill", "#6f5643", "-draw", `rectangle 0,${h * 0.48} ${w},${h * 0.52}`,
    ...circles(r, 150, w, h * 0.46, peaches, 48, 70), ...circles(r, 150, w, h * 0.48, peaches.slice(2), 44, 64, h * 0.53),
    "-blur", "0x2.5", ...finish(w, h)];
}

function bread(): string[] {
  const w = 1600, h = 1200;
  return ["xc:#e9e1d3", "-fill", "#d9cdb8", ...Array.from({ length: 12 }, (_, i) => ["-draw", `rectangle 0,${i * 100} ${w},${i * 100 + 6}`]).flat(),
    "-fill", "#6b4a2b", "-draw", `ellipse ${w / 2},${h / 2 + 40} 560,250 0,360`,
    "-fill", "#9c6b3c", "-draw", `ellipse ${w / 2},${h / 2} 540,230 0,360`,
    "-fill", "#c08a52", "-draw", `ellipse ${w / 2 - 40},${h / 2 - 40} 420,150 0,360`,
    "-stroke", "#e2c49a", "-strokewidth", "14", "-fill", "none", "-draw", `arc ${w / 2 - 300},${h / 2 - 160} ${w / 2 + 260},${h / 2 + 60} 200,320`,
    "-stroke", "none", "-blur", "0x6", ...finish(w, h)];
}

function sea(w: number, h: number, sky: [string, string], water: [string, string], horizon: number, sun?: string): string[] {
  const hy = Math.round(h * horizon);
  return ["(", "-size", `${w}x${hy}`, `gradient:${sky[0]}-${sky[1]}`, ")", "(", "-size", `${w}x${h - hy}`, `gradient:${water[0]}-${water[1]}`, ")", "-append",
    ...(sun ? ["-fill", sun, "-draw", `circle ${w * 0.62},${hy - 40} ${w * 0.62 + 70},${hy - 40}`, "-blur", "0x3"] : []),
    "-fill", "#ffffff22", ...Array.from({ length: 30 }, (_, i) => ["-draw", `rectangle ${(i * 157) % w},${hy + 20 + i * 17} ${((i * 157) % w) + 120 + (i % 5) * 40},${hy + 23 + i * 17}`]).flat(),
    "-blur", "0x1.5", ...finish(w, h)];
}

function lisbon(): string[] {
  const w = 1600, h = 1067, r = rng(3);
  const roofs = ["#c8553d", "#d1603d", "#b5452f", "#e07a5f", "#a63d2f"];
  const walls = ["#f4e3c8", "#f2d0a4", "#e9c46a", "#f1e4d3", "#d8e2dc"];
  const out = ["gradient:#ffd6a5-#f7ede2"];
  for (let row = 0; row < 5; row++) {
    const y0 = h * 0.35 + row * 140;
    for (let x = -40; x < w; x += 120 + r() * 120) {
      const bw = 130 + r() * 120, top = y0 - r() * 60;
      out.push("-fill", walls[Math.floor(r() * walls.length)], "-draw", `rectangle ${x},${top} ${x + bw},${h}`);
      out.push("-fill", roofs[Math.floor(r() * roofs.length)], "-draw", `polygon ${x - 10},${top} ${x + bw / 2},${top - 50} ${x + bw + 10},${top}`);
      for (let wy = top + 30; wy < top + 120; wy += 45) out.push("-fill", "#3d405b", "-draw", `rectangle ${x + 25},${wy} ${x + 45},${wy + 25}`);
    }
  }
  return [...out, "-blur", "0x1.2", ...finish(w, h)];
}

function food(): string[] {
  const w = 1600, h = 1600, r = rng(11);
  const out = ["xc:#d9c7a7", "-fill", "#cdb892", ...Array.from({ length: 16 }, (_, i) => ["-draw", `rectangle 0,${i * 100} ${w},${i * 100 + 4}`]).flat()];
  const plates: [number, number, number, string[]][] = [[480, 520, 330, ["#d1495b", "#e76f51", "#c1121f"]], [1150, 460, 260, ["#f4d35e", "#ee964b"]], [820, 1150, 300, ["#6a994e", "#a7c957", "#386641"]], [1300, 1180, 180, ["#f2cc8f", "#e07a5f"]]];
  for (const [x, y, rad, colors] of plates) {
    out.push("-fill", "#00000022", "-draw", `circle ${x + 14},${y + 18} ${x + rad + 14},${y + 18}`);
    out.push("-fill", "#fbfaf7", "-draw", `circle ${x},${y} ${x + rad},${y}`);
    out.push("-fill", "#efece4", "-draw", `circle ${x},${y} ${x + rad * 0.78},${y}`);
    for (let i = 0; i < 18; i++) {
      const a = r() * Math.PI * 2, d = r() * rad * 0.55, cx = Math.round(x + Math.cos(a) * d), cy = Math.round(y + Math.sin(a) * d), cr = Math.round(rad * (0.1 + r() * 0.12));
      out.push("-fill", colors[i % colors.length], "-draw", `circle ${cx},${cy} ${cx + cr},${cy}`);
    }
  }
  return [...out, "-blur", "0x2", ...finish(w, h)];
}

const IMAGES: Record<string, SeedImage> = {
  market: { id: "seed-img-market", width: 1600, height: 1067, recipe: market() },
  bread: { id: "seed-img-bread", width: 1600, height: 1200, recipe: bread() },
  sea1: { id: "seed-img-sea1", width: 1800, height: 1000, recipe: sea(1800, 1000, ["#dfe7ea", "#b8c8d1"], ["#7d93a3", "#3f5666"], 0.52) },
  sea2: { id: "seed-img-sea2", width: 1200, height: 1500, recipe: sea(1200, 1500, ["#f6d6ad", "#eaa47c"], ["#c98a6b", "#3d5a6c"], 0.58, "#fff1d6") },
  lisbon: { id: "seed-img-lisbon", width: 1600, height: 1067, recipe: lisbon() },
  food: { id: "seed-img-food", width: 1600, height: 1600, recipe: food() },
};

const img = (key: keyof typeof IMAGES, alt: string, caption = ""): DocNode => ({
  type: "image",
  attrs: { id: IMAGES[key].id, alt, caption, width: IMAGES[key].width, height: IMAGES[key].height },
});

// ---- Time --------------------------------------------------------------------

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();
const ago = (ms: number) => now - ms;

// ---- Authors -------------------------------------------------------------------

function loadEmails(): string[] {
  let raw = process.env.ALLOWED_EMAILS;
  if (!raw) {
    try {
      raw = readFileSync(path.join(ROOT, ".dev.vars"), "utf8").match(/^ALLOWED_EMAILS=(.*)$/m)?.[1];
    } catch {}
  }
  const emails = (raw ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (emails.length < 2) throw new Error("Set ALLOWED_EMAILS (two comma-separated emails) in the env or .dev.vars");
  return emails.slice(0, 2);
}

const emails = loadEmails();
const names = (process.env.SEED_NAMES ?? "Bibek,Mat").split(",").map((s) => s.trim());
const A = 0; // first author
const B = 1; // second author
const userRef = (i: number) => `(SELECT id FROM users WHERE email = ${sql(emails[i])})`;

// ---- Content ---------------------------------------------------------------------

type CommentSeed = {
  id: string;
  by: number;
  body: string;
  at: number;
  quote?: string; // anchored to this passage (must exist in the post)
  orphanQuote?: { quote: string; prefix: string; suffix: string }; // anchored to text that has since been edited away
  replies?: { id: string; by: number; body: string; at: number; reactions?: [number, string][] }[];
  reactions?: [number, string][];
  notify?: boolean; // leave an unsent digest notification
  edited?: boolean;
};

type PostSeed = {
  id: string;
  by: number;
  title: string;
  state: "draft" | "shared" | "public";
  created: number;
  shared?: number;
  published?: number;
  updated?: number;
  body: DocNode[];
  images?: (keyof typeof IMAGES)[];
  comments?: CommentSeed[];
  reactions?: [number, string][];
  readBy?: number; // the other author has opened it
};

const posts: PostSeed[] = [
  {
    id: "seed-why-emlog",
    by: A,
    title: "Why we started emlog",
    state: "public",
    created: ago(40 * DAY),
    shared: ago(40 * DAY),
    published: ago(39 * DAY),
    body: [
      p("For two years we wrote to each other in a Notion database. It worked, mostly. But comments got lost when we edited posts, images broke when we exported, and nothing about it felt like **writing**."),
      p("So we built our own little place. It does three things:"),
      ul("Lets us write, on a phone or a laptop, without fuss.", "Keeps comments attached to the sentence they're about.", "Every so often, lets us share a post with everyone else."),
      p("This is the first one we're sharing. Hello, and thanks for reading."),
    ],
    reactions: [[B, "❤️"], [B, "👏"]],
    readBy: B,
    comments: [
      { id: "seed-c-why-1", by: B, at: ago(39 * DAY), body: "Still can't believe we actually shipped this. Proud of us.", reactions: [[A, "❤️"]] },
    ],
  },
  {
    id: "seed-summer-food",
    by: A,
    title: "The best things we ate this summer",
    state: "public",
    created: ago(48 * DAY),
    shared: ago(47 * DAY),
    published: ago(46 * DAY),
    images: ["food"],
    body: [
      p("A ranked list, argued over at length, and still wrong."),
      img("food", "A table covered in plates of summer vegetables", "The tomato salad that started the argument."),
      ol(
        "**The tomato salad** at the place with no sign. Salt, oil, tomatoes that tasted like tomatoes.",
        "**Grilled corn** with lime and too much chili, eaten standing up.",
        "**Peach galette** from the market, which we have tried to recreate four times. ~~We will get it right.~~ We will not get it right.",
        "**Cold noodles** on the hottest day of the year.",
      ),
      p("Honourable mention: every sandwich eaten on a train."),
    ],
    readBy: B,
    comments: [
      {
        id: "seed-c-food-1",
        by: B,
        at: ago(46 * DAY),
        quote: "We will not get it right.",
        body: "Attempt five is happening this weekend and it WILL work.",
        replies: [{ id: "seed-c-food-1r", by: A, at: ago(45 * DAY), body: "I'll bring the ice cream for when it doesn't." }],
      },
    ],
  },
  {
    id: "seed-sea",
    by: B,
    title: "A week by the sea",
    state: "public",
    created: ago(20 * DAY),
    shared: ago(19 * DAY),
    published: ago(18 * DAY),
    images: ["sea1", "sea2"],
    body: [
      p("We went for the quiet and got it. The town empties out after Labor Day, and by Wednesday it was just us, the gulls, and a man who walked the same stretch of beach at 7am every day with a metal detector."),
      img("sea1", "Grey-blue sea under a wide sky", "The first morning, before the fog lifted."),
      p("Most days the water was the colour of slate. Then one afternoon the sun came out and everything went gold, and we sat on the sea wall and didn't say anything for an hour."),
      h(2, "Things I want to remember"),
      ul("The bakery that sold out of everything by ten.", "Reading on the porch while it rained.", "The metal detector man finally finding something (a bottle cap; he seemed thrilled)."),
      img("sea2", "A tall view of the sea wall at dusk", "Golden hour, the only one we got."),
      p("We're already talking about going back. Same week next year, same porch."),
    ],
    reactions: [[A, "❤️"], [A, "😮"]],
    readBy: A,
    comments: [
      {
        id: "seed-c-sea-1",
        by: A,
        at: ago(18 * DAY),
        quote: "the water was the colour of slate",
        body: "This is exactly it. I keep trying to describe it to people and failing.",
        reactions: [[B, "❤️"]],
      },
      {
        id: "seed-c-sea-2",
        by: A,
        at: ago(18 * DAY - 2 * HOUR),
        quote: "a bottle cap; he seemed thrilled",
        body: "Best moment of the trip honestly.",
        replies: [{ id: "seed-c-sea-2r", by: B, at: ago(17 * DAY), body: "He held it up like it was treasure 😂", reactions: [[A, "😂"]] }],
      },
    ],
  },
  {
    id: "seed-market",
    by: A,
    title: "Notes from the Sunday market",
    state: "shared",
    created: ago(12 * DAY),
    shared: ago(12 * DAY),
    updated: ago(10 * DAY),
    images: ["market"],
    body: [
      p("The peach guy is back. He says the season is late this year, and that the ones on the left of the table are for eating today and the ones on the right are for Wednesday."),
      img("market", "Crates of peaches and nectarines at a market stall", "Left pile: today. Right pile: Wednesday."),
      h(2, "What I bought"),
      ul("Peaches (both piles)", "A loaf of the seeded rye", "Too many tomatoes", "One very ugly squash"),
      h(2, "What I didn't buy"),
      p("The _forty-dollar_ honey. I stood there for a long time, though."),
      quote("If you don't come back next week, I'll know you went to the other honey guy."),
      p("I think he was joking."),
    ],
    reactions: [[B, "😂"]],
    readBy: B,
    comments: [
      {
        id: "seed-c-market-1",
        by: B,
        at: ago(11 * DAY),
        quote: "forty-dollar",
        body: "Forty dollars?? For honey??",
        replies: [
          { id: "seed-c-market-1r", by: A, at: ago(11 * DAY - 2 * HOUR), body: "It comes with a story about the bees. Each bee has a name." },
          { id: "seed-c-market-1r2", by: B, at: ago(11 * DAY - 3 * HOUR), body: "Ok that's actually worth it", reactions: [[A, "😂"]] },
        ],
      },
      {
        id: "seed-c-market-2",
        by: B,
        at: ago(11 * DAY - HOUR),
        orphanQuote: {
          quote: "the season is two weeks late because of the cold snap in April",
          prefix: "The peach guy is back. He says ",
          suffix: ", and that the ones on the left",
        },
        body: "Is that why the strawberries were weird too?",
        replies: [{ id: "seed-c-market-2r", by: A, at: ago(10 * DAY), body: "Probably! (I cut this line, it was too much peach detail.)" }],
      },
      { id: "seed-c-market-3", by: B, at: ago(10 * DAY), body: "Can we go together next Sunday? I want to meet the honey guy.", reactions: [[A, "❤️"]] },
    ],
  },
  {
    id: "seed-bread",
    by: B,
    title: "On learning to bake bread badly",
    state: "shared",
    created: ago(9 * DAY),
    shared: ago(8 * DAY),
    updated: ago(6 * DAY),
    images: ["bread"],
    body: [
      p("Loaf number seven came out of the oven looking like a hockey puck, and I've decided that's fine."),
      img("bread", "A flat, dense loaf of bread on a cooling rack", "Loaf seven. Structurally sound. Emotionally devastating."),
      p("Things I have learned so far, in the order I learned them:"),
      ol(
        "Starter is a pet. It needs feeding and it will judge you.",
        "The recipe says \"until doubled\" and it means it.",
        "~~Instant yeast is cheating.~~ Instant yeast is fine, actually.",
        "A Dutch oven is worth whatever it costs.",
      ),
      h(3, "The schedule that finally worked"),
      code("Fri 9pm   feed starter\nSat 9am   mix, rest 1h\nSat 10am  folds every 30 min x4\nSat 2pm   shape, fridge overnight\nSun 9am   bake 250C, 20 lid on / 25 lid off"),
      p("Next week: trying the [Tartine country loaf](https://example.com/tartine). Pray for me."),
    ],
    reactions: [[A, "🔥"], [A, "😂"]],
    readBy: A,
    comments: [
      {
        id: "seed-c-bread-1",
        by: A,
        at: ago(8 * DAY),
        quote: "Starter is a pet. It needs feeding and it will judge you.",
        body: "Ours would not survive a week with us.",
        replies: [{ id: "seed-c-bread-1r", by: B, at: ago(8 * DAY - HOUR), body: "That's why I named it. You can't let something with a name die.", reactions: [[A, "😂"]] }],
      },
      { id: "seed-c-bread-2", by: A, at: ago(7 * DAY), quote: "looking like a hockey puck", body: "I would still eat the hockey puck 😭", edited: true },
    ],
  },
  {
    id: "seed-running",
    by: A,
    title: "Running again",
    state: "shared",
    created: ago(5 * DAY),
    shared: ago(5 * DAY),
    body: [
      p("Three weeks back now. I'm slower than I was, and my knees have opinions, but the part where your head goes quiet around minute twenty is still there."),
      p("The new rule is **no watch** for the first month. Just out the door, around the reservoir, home."),
      h(2, "What's helping"),
      ul("Going early, before I can talk myself out of it", "The same loop every time, so there's nothing to decide", "Not telling anyone (until now)"),
      p("Next goal: the long way round, without stopping at the bench."),
    ],
    readBy: B,
    comments: [
      {
        id: "seed-c-run-1",
        by: B,
        at: ago(40 * MIN),
        quote: "the part where your head goes quiet around minute twenty",
        body: "Yes!! This is why I keep going too.",
        notify: true,
      },
      { id: "seed-c-run-2", by: B, at: ago(35 * MIN), body: "Can I come on the reservoir loop one morning? I'll be slow, I promise.", notify: true },
    ],
  },
  {
    id: "seed-reading",
    by: B,
    title: "Reading list for October",
    state: "shared",
    created: ago(3 * DAY),
    shared: ago(3 * DAY),
    body: [
      p("Things I'm reading or about to read. Tell me if any of these are bad so I can skip them."),
      ul(
        "**A Swim in a Pond in the Rain**: halfway. Every chapter makes me want to write.",
        "**The Overstory**: finally. Everyone said it was slow and everyone was right, and I love it.",
        "**Piranesi**: rereading, because it's October and it feels like an October book.",
      ),
      hr,
      p("Also, the essay you sent about walking. I read it twice. More of those, please."),
    ],
  },
  {
    id: "seed-rituals",
    by: B,
    title: "Small rituals",
    state: "shared",
    created: ago(20 * HOUR),
    shared: ago(20 * HOUR),
    body: [
      p("Coffee in the blue mug. The window open a crack, even in winter. Ten minutes with a book before I look at my phone."),
      p("None of these are important. All of them are load-bearing."),
      quote("We are what we repeatedly do."),
      p("I don't know who actually said that first, but I think about it every morning at the blue mug."),
    ],
  },
  {
    id: "seed-lisbon",
    by: A,
    title: "Trip planning: Lisbon",
    state: "draft",
    created: ago(2 * DAY),
    updated: ago(1 * DAY),
    images: ["lisbon"],
    body: [
      p("Rough notes. Not ready to share yet."),
      img("lisbon", "Warm pink and orange rooftops", "Mood board, more or less."),
      h(2, "Must do"),
      ul("Tram 28, early, before the crowds", "Pastéis at the place in Belém", "A day trip to Sintra"),
      h(2, "Maybe"),
      ul("Fado night? Ask around for one that isn't a tourist trap", "The tile museum"),
    ],
  },
  {
    id: "seed-moving",
    by: B,
    title: "Half-finished thoughts on the move",
    state: "draft",
    created: ago(1 * DAY),
    updated: ago(3 * HOUR),
    body: [
      p("It's strange how the apartment already feels like someone else's. The boxes have taken over the living room and I keep reaching for things that are packed."),
      p("I want to write something about leaving, but I don't know what it is yet."),
    ],
  },
];

// ---- SQL -------------------------------------------------------------------------

function sql(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(Math.round(v));
  return `'${v.replace(/'/g, "''")}'`;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const lines: string[] = [];
const stmt = (table: string, row: Record<string, string | number | null | undefined>, verb = "INSERT OR REPLACE") =>
  lines.push(`${verb} INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map((v) => (typeof v === "string" && v.startsWith("(SELECT") ? v : sql(v))).join(", ")});`);

// Authors: same username rule as first sign-in. Only set the display name if it's still the default.
emails.forEach((email, i) => {
  const local = email.split("@")[0];
  const username = local.replace(/[^a-z0-9-]/g, "").slice(0, 32) || "author";
  stmt("users", { id: `seed-user-${i + 1}`, email, username, display_name: names[i] ?? local, created_at: ago(60 * DAY) }, "INSERT OR IGNORE");
  lines.push(`UPDATE users SET display_name = ${sql(names[i] ?? local)} WHERE email = ${sql(email)} AND display_name = ${sql(local)};`);
});

// Clear previous seed rows that hang off posts (comments/reactions/notifications are recreated below).
lines.push(`DELETE FROM posts WHERE id LIKE 'sample-%';`); // the first, simpler seed
// Sample posts are reset to their sample comments and reactions (anything added while tinkering goes too).
lines.push(`DELETE FROM comment_notifications WHERE comment_id IN (SELECT id FROM comments WHERE post_id LIKE 'seed-%');`);
lines.push(`DELETE FROM reactions WHERE id LIKE 'seed-%' OR (target_type = 'post' AND target_id LIKE 'seed-%') OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE post_id LIKE 'seed-%'));`);
lines.push(`DELETE FROM comments WHERE post_id LIKE 'seed-%';`);
lines.push(`DELETE FROM read_state WHERE post_id LIKE 'seed-%';`);

let reactionN = 0;
const react = (target_type: "post" | "comment", target_id: string, [by, emoji]: [number, string], at: number) =>
  stmt("reactions", { id: `seed-r-${++reactionN}`, target_type, target_id, user_id: userRef(by), emoji, created_at: at });

for (const post of posts) {
  const doc: DocNode = { type: "doc", content: post.body };
  const text = toPlainText(doc);
  const updated = post.updated ?? post.shared ?? post.created; // publishing doesn't count as an edit
  stmt("posts", {
    id: post.id,
    author_id: userRef(post.by),
    title: post.title,
    slug: slugify(post.title),
    body_json: JSON.stringify(doc),
    body_md: toMarkdown(doc),
    body_text: text,
    state: post.state,
    rev: 1,
    created_at: post.created,
    updated_at: updated,
    shared_at: post.state === "draft" ? null : post.shared,
    published_at: post.state === "public" ? post.published : null,
    source: "seed",
  });

  for (const key of post.images ?? []) {
    const im = IMAGES[key];
    stmt("images", {
      id: im.id,
      post_id: post.id,
      uploader_id: userRef(post.by),
      r2_key: `images/${im.id}.jpg`,
      content_type: "image/jpeg",
      width: im.width,
      height: im.height,
      created_at: post.created,
    });
  }

  for (const r of post.reactions ?? []) react("post", post.id, r, updated + HOUR);
  if (post.readBy !== undefined) {
    stmt("read_state", { user_id: userRef(post.readBy), post_id: post.id, last_read_at: (post.shared ?? post.created) + HOUR });
  }

  for (const c of post.comments ?? []) {
    let anchor: { quote: string; prefix: string; suffix: string; pos_hint: number } | null = null;
    if (c.quote) {
      const i = text.indexOf(c.quote);
      if (i === -1) throw new Error(`Seed comment ${c.id}: "${c.quote}" isn't in "${post.title}"`);
      anchor = makeAnchor(text, i, i + c.quote.length);
    } else if (c.orphanQuote) {
      anchor = { ...c.orphanQuote, pos_hint: 31 };
    }
    stmt("comments", {
      id: c.id,
      post_id: post.id,
      parent_id: null,
      author_id: userRef(c.by),
      body_md: c.body,
      quote: anchor?.quote,
      prefix: anchor?.prefix,
      suffix: anchor?.suffix,
      pos_hint: anchor?.pos_hint,
      created_at: c.at,
      edited_at: c.edited ? c.at + 10 * MIN : null,
    });
    for (const r of c.reactions ?? []) react("comment", c.id, r, c.at + HOUR);
    if (c.notify) {
      stmt("comment_notifications", {
        id: `seed-n-${c.id}`,
        recipient_id: userRef(post.by),
        comment_id: c.id,
        created_at: c.at,
        origin: "http://localhost:5173",
      });
    }
    for (const r of c.replies ?? []) {
      stmt("comments", { id: r.id, post_id: post.id, parent_id: c.id, author_id: userRef(r.by), body_md: r.body, created_at: r.at });
      for (const x of r.reactions ?? []) react("comment", r.id, x, r.at + HOUR);
    }
  }
}

// Subscribers for the public side.
const subs: [string, string, string][] = [
  ["seed-sub-1", "reader.one@example.com", "confirmed"],
  ["seed-sub-2", "another.reader@example.com", "confirmed"],
  ["seed-sub-3", "mom@example.com", "confirmed"],
  ["seed-sub-4", "maybe.later@example.com", "pending"],
];
for (const [id, email, status] of subs) {
  stmt("subscribers", { id, email, status, confirm_token: status === "pending" ? `${id}-confirm` : null, unsubscribe_token: `${id}-unsub`, created_at: ago(30 * DAY) });
}

const sqlFile = path.join(WORK, "seed.sql");
writeFileSync(sqlFile, lines.join("\n") + "\n");

// ---- Images ------------------------------------------------------------------------

function haveMagick(): boolean {
  try {
    execFileSync("magick", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const imageFiles: { key: string; file: string }[] = [];
if (haveMagick()) {
  for (const im of Object.values(IMAGES)) {
    const hash = createHash("sha1").update(JSON.stringify(im)).digest("hex").slice(0, 8);
    const file = path.join(WORK, `${im.id}-${hash}.jpg`);
    if (!existsSync(file)) {
      const [first, ...rest] = im.recipe;
      execFileSync("magick", ["-size", `${im.width}x${im.height}`, first, ...rest, "-strip", "-quality", "84", file]);
    }
    imageFiles.push({ key: `images/${im.id}.jpg`, file });
  }
} else {
  console.warn("ImageMagick not found: posts will show missing images. Install it (brew install imagemagick) and re-run.");
}

// ---- Apply (local only) --------------------------------------------------------------

const wrangler = (args: string[]) =>
  execFileSync("npx", ["wrangler", ...args], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] }).toString();

console.log("Applying migrations to the local database…");
wrangler(["d1", "migrations", "apply", "emlog", "--local"]);
console.log("Inserting sample data…");
wrangler(["d1", "execute", "emlog", "--local", "--file", sqlFile]);
for (const { key, file } of imageFiles) {
  wrangler(["r2", "object", "put", `emlog-images/${key}`, "--local", "--file", file, "--content-type", "image/jpeg"]);
}
console.log(`Done: ${posts.length} posts, ${imageFiles.length} images, comments, reactions and ${subs.length} subscribers for ${emails.join(" and ")}.`);
