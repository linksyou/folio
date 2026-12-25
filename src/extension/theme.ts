/** Shared by the bilingual reader, the settings preview and injected web text. */
export const readingInk = { label: "靛", light: "#2c4777", dark: "#b3c6ee" } as const;

/** Shared by extension pages and the inner controls in a shadow root. */
export function readingTheme(selector: string) {
  return `/* 素页 · neutral paper, ink actions and a single indigo accent. */
${selector} {
  color-scheme: light dark;
  --paper: #ffffff;
  --canvas: #f5f4f0;
  --raised: #ffffff;
  --reading-ink: ${readingInk.light};
  --rail-paper: #efede7;
  --rail-ink: #3f3e3a;
  --rail-line: #e4e1d9;
  --settings-paper: #ffffff;
  --settings-rule: #e4e1d9;
  --ink: #1d1e21;
  --muted: #6d6b65;
  --rule: #e4e1d9;
  --line: #cfcbc0;
  --wash: #efede7;
  --accent: #2f4b8f;
  --action: #1d1e21;
  --on-action: #fbfaf7;
  --hover: #33353a;
  --tint: #e8edf7;
  --switch: #cfcbc0;
  --success: #2b7250;
  --error: #b3261e;
  --warning: #fbece4;
  --radius: 10px;
  --shadow: 0 1px 2px #1d1e210a, 0 12px 32px #1d1e2114;
  --song: "Songti SC", STSong, "Noto Serif CJK SC", "Source Han Serif SC", SimSun, serif;
  --serif: "Iowan Old Style", "Palatino Linotype", Georgia, var(--song);
  --book: "Iowan Old Style", "Charter", Georgia, var(--song);
  --text: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  --ease: cubic-bezier(.2,.8,.2,1);
}
@media (prefers-color-scheme: dark) {
  ${selector} {
    --paper: #1c1e22;
    --canvas: #151619;
    --raised: #25282d;
    --reading-ink: ${readingInk.dark};
    --rail-paper: #181a1d;
    --rail-ink: #c9c7c0;
    --rail-line: #2c2f35;
    --settings-paper: #1c1e22;
    --settings-rule: #2c2f35;
    --ink: #eceae4;
    --muted: #a09e97;
    --rule: #2c2f35;
    --line: #3c4048;
    --wash: #25282d;
    --accent: #a9bef5;
    --action: #eceae4;
    --on-action: #16171a;
    --hover: #ffffff;
    --tint: #232b3d;
    --switch: #3c4048;
    --success: #8fd4ae;
    --warning: #3a2224;
    --error: #ff9f95;
    --shadow: 0 1px 2px #00000033, 0 16px 40px #00000059;
  }
}
`;
}
