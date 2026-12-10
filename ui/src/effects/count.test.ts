import { describe, expect, it } from "vitest";
import { countCells } from "./count";

describe("countCells", () => {
  it("gives every numeral a cell of the common width and leaves the colon its own", () => {
    expect(countCells("0:20")).toEqual([
      { char: "0", digit: true },
      { char: ":", digit: false },
      { char: "2", digit: true },
      { char: "0", digit: true },
    ]);
  });

  it("keeps as many cells as the count has characters, so a count of one length never reflows", () => {
    expect(countCells("4:59")).toHaveLength(countCells("4:11").length);
    expect(countCells("1:00:00").filter((cell) => cell.digit)).toHaveLength(5);
  });

  it("has no cells for an empty count", () => {
    expect(countCells("")).toEqual([]);
  });
});
