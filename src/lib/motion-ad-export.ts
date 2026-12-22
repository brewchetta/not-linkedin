// Exporting a WHOLE animated ad (motion-ad.ts) from the motion tools: every layer's animation, in one file, in any of
// the six handoff formats. Each layer is exported by the ordinary single-animation exporters with its own class name
// (`ad-headline`...), so there is nothing ad-specific to keep in step; this file only joins the pieces safely:
//
//   CSS        the layers one after another, each under a comment heading.
//   JSON       one object: the ad size and each layer's spec, keyed by layer.
//   JS         each layer inside its own `{ ... }` block, so the `const element` and `play` of one layer can't clash
//              with the next.
//   SwiftUI,   the layers one after another, with the shared helpers (`import SwiftUI`, `InsetRect`, `springEasing`)
//   Compose    kept only the first time they appear, so the file compiles.
//
// Layers with no animation are left out (JSON lists them with no tracks, so the handoff still names every layer).
//
// Pure: no framework imports, no network, no clock (motion-ad-export.test.ts).
import { AD_LAYERS, frameSize, layerClass, type AdTimeline } from "./motion-ad.ts";
import { toCss, toJsonSpec, type MotionExportFormat } from "./motion-export.ts";
import { toGsap, toWaapi } from "./motion-export-js.ts";
import { KOTLIN_SPRING, SWIFT_INSET_RECT, toCompose, toSwiftUI } from "./motion-export-native.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";

// Removes every occurrence of `block` after the first (the shared helpers of the native snippets).
function keepFirst(text: string, block: string): string {
  const first = text.indexOf(block);
  if (first === -1) return text;
  const head = text.slice(0, first + block.length);
  return head + text.slice(first + block.length).split(block).join("");
}

/** The whole ad in one format. Throws like the single exporters do for a layer that did not pass the gate. */
export function exportAd(timeline: AdTimeline, tokens: MotionTokenValues, format: MotionExportFormat): string {
  const animated = AD_LAYERS.filter((layer) => timeline.layers[layer.id].tracks.length > 0);
  const size = frameSize(timeline.format);

  if (format === "json") {
    const layers = Object.fromEntries(AD_LAYERS.map((layer) => [layer.id, JSON.parse(toJsonSpec(timeline.layers[layer.id], tokens, layerClass(layer.id)))]));
    return `${JSON.stringify({ format: timeline.format, width: size.width, height: size.height, layers }, null, 2)}\n`;
  }

  const intro = `Animated ad, ${timeline.format} (${size.width} x ${size.height}): ${animated.length} of ${AD_LAYERS.length} layers animate.`;
  if (format === "css") {
    const parts = animated.map((layer) => `/* ---------- ${layer.label} (.${layerClass(layer.id)}) ---------- */\n\n${toCss(timeline.layers[layer.id], tokens, layerClass(layer.id))}`);
    return `/* ${intro} */\n\n${parts.join("\n")}`;
  }
  if (format === "waapi" || format === "gsap") {
    const exporter = format === "waapi" ? toWaapi : toGsap;
    const parts = animated.map((layer) => {
      const code = exporter(timeline.layers[layer.id], tokens, layerClass(layer.id)).trimEnd();
      return `// ---------- ${layer.label} (.${layerClass(layer.id)}) ----------\n{\n${code
        .split("\n")
        .map((line) => (line === "" ? "" : `  ${line}`))
        .join("\n")}\n}`;
    });
    return `// ${intro}\n\n${parts.join("\n\n")}\n`;
  }
  const exporter = format === "swiftui" ? toSwiftUI : toCompose;
  const parts = animated.map((layer) => `// ---------- ${layer.label} ----------\n${exporter(timeline.layers[layer.id], tokens)}`);
  let text = `// ${intro}\n\n${parts.join("\n")}`;
  text = format === "swiftui" ? keepFirst(keepFirst(text, `${SWIFT_INSET_RECT.join("\n")}\n\n`), "import SwiftUI\n") : keepFirst(text, `${KOTLIN_SPRING.join("\n")}\n`);
  return text;
}
