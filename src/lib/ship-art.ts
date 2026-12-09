// The drawings for the pirate-ship intro, as SVG markup STRINGS.
//
// Why strings and not React components? The intro redraws its moving parts (ship, waves, flag...)
// about 60 times a second. Rebuilding React elements that often would be wasteful, so the
// component renders this markup ONCE and then only changes the `transform` of a few named groups
// each frame (see src/app/_components/ShipIntro.tsx). The groups are found by their CSS classes,
// which is why every drawing takes a class prefix.
//
// This is pure code (strings in, strings out): no browser, no page. Nothing here comes from a
// visitor or a database, so putting it in the page with dangerouslySetInnerHTML is safe: it is
// all written in this file.
//
// Colours are not hard-coded: every shape uses a CSS variable (--second = ink, --accent = pale
// pink, --main = dark red, --sea1..4 = the layers of sea). ShipIntro sets those variables on the
// intro's root element, so the palette lives in ONE place.
import { STAGE_WIDTH, seededRandom } from "./ship-intro.ts";

// The five wave layers, back to front. Each: class, top y, height, wave length (px), wave height,
// fill colour, seed for the gouge marks, slide speed (px per second), bob (px up and down).
export type WaveSpec = readonly [string, number, number, number, number, string, number, number, number];
export const FAR_WAVES: readonly WaveSpec[] = [
  ["sail-b1", 585, 520, 320, 10, "var(--sea1)", 3, 16, 3],
  ["sail-b2", 650, 460, 420, 18, "var(--sea2)", 5, 30, 5],
];
export const MID_WAVES: readonly WaveSpec[] = [["sail-b3", 735, 400, 480, 22, "var(--sea3)", 7, 52, 6]];
export const NEAR_WAVES: readonly WaveSpec[] = [["sail-b4", 900, 280, 620, 40, "var(--sea4)", 9, 96, 9]];
/** Home spots of the three clouds: x, y, size. */
export const CLOUDS: readonly (readonly [number, number, number])[] = [
  [360, 200, 1.5],
  [1330, 170, 1.2],
  [1720, 360, 0.9],
];
/** How many foam streaks trail the ship. */
export const FOAM_COUNT = 9;

/**
 * A band of carved wave: a wavy top edge that repeats every `period` pixels, plus pale "gouge"
 * marks (the cut lines of a linocut print). It is drawn wider than the screen so that sliding it
 * left by less than one period never reveals an edge.
 */
export function waveBand(cls: string, y: number, h: number, period: number, amp: number, fill: string, seed: number): string {
  const count = Math.ceil((STAGE_WIDTH + 2 * period) / period);
  let d = "M" + -period + " " + y;
  let gouges = "";
  for (let i = 0; i < count; i++) {
    // One wave: a curve up (`q`) then a smooth continuation down (`t`).
    d += "q" + period / 4 + " " + -amp + " " + period / 2 + " 0t" + period / 2 + " 0";
    const rand = seededRandom(seed);
    for (let k = 0; k < 4; k++) {
      const x = -period + i * period + rand() * period;
      const yy = y + 14 + rand() * (h - 40);
      const len = 24 + rand() * 46;
      gouges += "M" + x.toFixed(0) + " " + yy.toFixed(0) + "q" + len / 2 + " -9 " + len + " 0";
    }
  }
  // Close the shape down to the bottom of the band and back to the start.
  d += "V" + (y + h) + "H" + -period + "Z";
  return (
    '<g class="' + cls + '"><path d="' + d + '" style="fill:' + fill + '"/>' +
    '<path d="' + gouges + '" style="fill:none;stroke:var(--accent);stroke-width:5;stroke-linecap:round;opacity:.85"/></g>'
  );
}

/** A carved cloud: a pale shape with a thick ink edge and hatch lines under it, centred on (0,0). */
export function cloud(cls: string): string {
  return (
    '<g class="' + cls + '"><path d="M-130 0Q-146 -52 -86 -56Q-68 -112 -4 -88Q52 -126 100 -78Q160 -80 150 -26Q158 4 120 8Q0 18 -130 0Z" style="fill:var(--accent);stroke:var(--second);stroke-width:7;stroke-linejoin:round"/>' +
    '<path d="M-96 -18H-40M-14 -30H46M70 -22H116M-70 40H24M50 36H100M-30 62H10" style="fill:none;stroke:var(--second);stroke-width:6;stroke-linecap:round"/></g>'
  );
}

/** The skull and crossbones (the Jolly Roger), centred near (0,0): about 120 wide and 150 tall. */
export function skull(cls: string): string {
  const knobs = [[-50, 32], [50, 32], [-50, 84], [50, 84]]
    .map((p) => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="8" style="fill:var(--accent)"/>')
    .join("");
  return (
    '<g class="' + cls + '"><path d="M-48 34L48 82M48 34L-48 82" style="fill:none;stroke:var(--accent);stroke-width:11;stroke-linecap:round"/>' + knobs +
    '<path d="M-34 -4Q-40 -52 0 -54Q40 -52 34 -4Q32 12 20 20V38H-20V20Q-32 12 -34 -4Z" style="fill:var(--accent)"/>' +
    '<circle cx="-15" cy="-10" r="10" style="fill:var(--second)"/><circle cx="15" cy="-10" r="10" style="fill:var(--second)"/><path d="M0 4L-7 17H7Z" style="fill:var(--second)"/>' +
    '<path d="M-10 38V27M0 38V26M10 38V27" style="fill:none;stroke:var(--second);stroke-width:3.5"/></g>'
  );
}

/** One sail: name, mast x, outline, half width, top y, bottom y. */
type SailSpec = readonly [string, number, string, number, number, number];
const SAILS: readonly SailSpec[] = [
  ["mz", -200, "M-80 -356H80Q88 -290 96 -216Q0 -200 -96 -216Q-88 -290 -80 -356Z", 80, -356, -216],
  ["mc", 0, "M-170 -376H170Q184 -280 198 -196Q0 -172 -198 -196Q-184 -280 -170 -376Z", 170, -376, -196],
  ["mt", 0, "M-150 -536H150Q162 -450 176 -386Q0 -362 -176 -386Q-162 -450 -150 -536Z", 150, -536, -386],
  ["ft", 230, "M-100 -436H100Q108 -380 116 -316Q0 -298 -116 -316Q-108 -380 -100 -436Z", 100, -436, -316],
  ["fc", 230, "M-115 -306H115Q126 -250 136 -192Q0 -174 -136 -192Q-126 -250 -115 -306Z", 115, -306, -192],
];
/** How many sails the ship has (the animation gives each its own gentle swell). */
export const SAIL_COUNT = SAILS.length;

/**
 * The pirate ship: waterline amidships at (0,0), bow pointing right. Its sails, flag and pennants
 * are wrapped in groups named `<cls>-s`, `<cls>-f`, `<cls>-p1` and `<cls>-p2` so the animation can
 * move them.
 */
export function ship(cls: string): string {
  const line = (d: string, w: number, c: string) =>
    '<path d="' + d + '" style="fill:none;stroke:' + c + ";stroke-width:" + w + ';stroke-linecap:round;stroke-linejoin:round"/>';
  const ink = "var(--second)";
  const pale = "var(--accent)";
  let sails = "";
  let yards = "";
  let ratlines = "";
  let rail = "M-246 -112V-134H238";
  let ports = "";
  SAILS.forEach((s) => {
    const halfWidth = s[3];
    const yTop = s[4];
    const yBottom = s[5];
    // Stitching: three vertical seams and a few short diagonal cloth lines.
    let detail = "";
    [-0.5, 0, 0.5].forEach((f) => {
      detail += "M" + Math.round(halfWidth * f * 0.95) + " " + (yTop + 10) + "V" + (yBottom - 26);
    });
    for (let y = yTop + 34; y < yBottom - 30; y += 26) {
      detail += "M" + Math.round(halfWidth * 0.5) + " " + y + "l" + Math.round(halfWidth * 0.3) + " -9";
    }
    sails +=
      '<g transform="translate(' + s[1] + ' 0)"><g class="' + cls + '-s"><path d="' + s[2] + '" style="fill:var(--accent);stroke:var(--second);stroke-width:6;stroke-linejoin:round"/>' +
      line(detail, 3.5, ink) +
      '<rect x="' + -Math.round(halfWidth * 0.42) + '" y="' + Math.round(yTop + (yBottom - yTop) * 0.42) + '" width="36" height="42" style="fill:var(--main);stroke:var(--second);stroke-width:3"/></g></g>';
  });
  // The yards: the horizontal poles each sail hangs from. x, y, length.
  [[0, -540, 320], [0, -380, 360], [230, -440, 220], [230, -310, 250], [-200, -360, 180]].forEach((y) => {
    yards += '<rect x="' + (y[0] - y[2] / 2) + '" y="' + (y[1] - 6) + '" width="' + y[2] + '" height="12" style="fill:var(--second)"/>';
  });
  // Ratlines: the rope "ladder" rungs between the main mast's side ropes.
  for (let k = 1; k < 6; k++) {
    const y = -380 + k * 45;
    const x = 4 + (y + 380) * 0.358;
    ratlines += "M" + (-x).toFixed(0) + " " + y + "H" + x.toFixed(0);
  }
  // The railing posts along the deck, and the gun ports (square windows with a cannon) in the hull.
  for (let x = -246; x <= 238; x += 28) rail += "M" + x + " -134V-112";
  [-210, -130, -50, 30, 110, 190].forEach((x) => {
    ports += '<rect x="' + (x - 17) + '" y="-98" width="34" height="26" style="fill:var(--accent)"/><circle cx="' + x + '" cy="-85" r="8" style="fill:var(--second)"/>';
  });
  const masts = [[-200, -430], [0, -620], [230, -520]]
    .map((m) => '<rect x="' + (m[0] - 7) + '" y="' + m[1] + '" width="14" height="' + (-m[1] - 100) + '" style="fill:var(--second)"/>')
    .join("");
  return (
    '<g class="' + cls + '">' + line("M340 -140L530 -222", 11, ink) +
    // The jib sail at the bow.
    '<path d="M516 -218L254 -488L334 -152Z" style="fill:var(--accent);stroke:var(--second);stroke-width:6;stroke-linejoin:round"/>' + line("M470 -228L270 -440M400 -236L276 -396", 3.5, ink) +
    masts + sails + yards +
    // The rigging: ropes from the mast tops down to the bow, stern and deck.
    line("M0 -616L516 -216M0 -616L230 -520M230 -516L504 -212M0 -616L-336 -152M-200 -426L-342 -152M-4 -380L-100 -112M4 -380L100 -112M226 -300L150 -110M234 -300L316 -112" + ratlines, 3, ink) +
    // The hull, with pale planking lines.
    '<path d="M-340 -150H-250V-110H250Q320 -112 392 -172Q378 -50 280 18H-240Q-330 -10 -340 -150Z" style="fill:var(--second)"/>' +
    line("M-316 -62Q0 -42 338 -72M-296 -22Q0 0 294 -32", 5, pale) + ports +
    // The stern cabin: windows, railing and a lantern on a post.
    '<rect x="-322" y="-142" width="22" height="24" style="fill:var(--accent)"/><rect x="-290" y="-142" width="22" height="24" style="fill:var(--accent)"/>' +
    line("M-344 -150V-178H-246V-150M-320 -178V-150M-296 -178V-150M-272 -178V-150M-340 -178V-228", 5, ink) +
    '<path d="M-352 -228H-328L-332 -256H-348Z" style="fill:var(--accent);stroke:var(--second);stroke-width:4;stroke-linejoin:round"/><circle cx="-340" cy="-241" r="4" style="fill:var(--second)"/>' +
    line(rail, 5, ink) + line("M306 -84V-30M292 -76H320M286 -42Q306 -14 326 -42", 5, pale) + '<circle cx="306" cy="-90" r="6" style="fill:none;stroke:var(--accent);stroke-width:4"/>' +
    // The crow's nest at the top of the main mast.
    '<path d="M-36 -612H36L26 -578H-26Z" style="fill:var(--second)"/>' + line("M-22 -596H22", 4, pale) +
    // The two pennants, then the flag with the skull on it (each in a group the animation moves).
    '<g transform="translate(230 -520)"><g class="' + cls + '-p1"><path d="M0 0L-96 12L0 24Z" style="fill:var(--accent);stroke:var(--second);stroke-width:4;stroke-linejoin:round"/></g></g>' +
    '<g transform="translate(-200 -430)"><g class="' + cls + '-p2"><path d="M0 0L-84 10L0 20Z" style="fill:var(--second)"/></g></g>' +
    line("M0 -706V-618", 8, ink) +
    '<g transform="translate(0 -700)"><g class="' + cls + '-f"><path d="M-6 0H-196L-174 60L-196 120H-6Z" style="fill:var(--second)"/><g transform="translate(-98 50) scale(.6)">' + skull(cls + "-sk") + "</g></g></g></g>"
  );
}

/** A full-canvas SVG layer (the same size as the 1920 x 1080 stage) wrapping some drawing. */
function layer(cls: string, inner: string, accessibility = 'aria-hidden="true"'): string {
  return '<svg class="si-art ' + cls + '" viewBox="0 0 1920 1080" ' + accessibility + ">" + inner + "</svg>";
}

/**
 * The whole scene, back to front: far waves and clouds, the ship, the middle waves, the foam, the
 * near waves, the red wash and the skull stamp. (The words are real HTML, added by the component.)
 */
export function sceneMarkup(): string {
  const bands = (list: readonly WaveSpec[]) => list.map((d) => waveBand(d[0], d[1], d[2], d[3], d[4], d[5], d[6])).join("");
  let foam = "";
  for (let i = 0; i < FOAM_COUNT; i++) {
    foam += '<path class="sail-foam" d="M0 0q18 -12 38 0" style="fill:none;stroke:var(--accent);stroke-width:6;stroke-linecap:round"/>';
  }
  return (
    layer("sail-farl", CLOUDS.map((_, i) => cloud("sail-cl" + i)).join("") + bands(FAR_WAVES)) +
    layer("sail-shipl", '<g class="sail-ship">' + ship("sail-sh") + "</g>", 'role="img" aria-label="A pirate ship with a skull-and-crossbones flag sailing across the waves"') +
    layer("sail-midl", bands(MID_WAVES)) +
    layer("sail-foaml", foam) +
    layer("sail-nearl", bands(NEAR_WAVES)) +
    // The light red wash that fades up behind the end-card words.
    '<div class="sail-scrim" style="position:absolute;inset:0;opacity:0;background:linear-gradient(90deg, color-mix(in srgb, var(--ground) 90%, transparent) 0%, color-mix(in srgb, var(--ground) 90%, transparent) 50%, color-mix(in srgb, var(--ground) 30%, transparent) 100%)"></div>' +
    // The stamp: a pale ring, a black disc, a dotted ring and the skull, 548 px across.
    layer(
      "sail-stampl",
      '<g class="sail-stamp"><circle r="274" style="fill:var(--accent)"/><circle r="256" style="fill:var(--second)"/><circle r="232" style="fill:none;stroke:var(--accent);stroke-width:8;stroke-dasharray:3 22;stroke-linecap:round"/><g transform="translate(0 -57) scale(3)">' + skull("sail-sk") + "</g></g>",
      'role="img" aria-label="A skull-and-crossbones stamp"',
    )
  );
}
