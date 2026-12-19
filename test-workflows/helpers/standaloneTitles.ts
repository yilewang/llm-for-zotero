import { assert } from "chai";

type TitleStyle = Pick<CSSStyleDeclaration, "fontSize" | "fontWeight">;

export function assertStandaloneTitles(
  main: TitleStyle,
  side: TitleStyle,
  fontScale: string,
) {
  const scale = Number(fontScale);
  assert.isAbove(scale, 0, "the standalone window has a font scale");
  assert.closeTo(
    parseFloat(main.fontSize),
    13 * scale,
    0.02,
    "main title size",
  );
  assert.equal(main.fontWeight, "600", "main title weight");
  assert.closeTo(
    parseFloat(side.fontSize),
    12 * scale,
    0.02,
    "side title size",
  );
  assert.equal(side.fontWeight, "500", "side title weight");
}
