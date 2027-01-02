import { describe, expect, it } from "vitest";
import { agruparNoches } from "./contabilidad";

describe("contabilidad: noches sin apunte", () => {
  it("agrupa noches seguidas en estancias con su día de salida", () => {
    expect(agruparNoches(["2027-04-30", "2027-04-29", "2027-05-01", "2027-01-16", "2027-01-16"])).toEqual([
      { entrada: "2027-01-16", salida: "2027-01-17", noches: 1 },
      { entrada: "2027-04-29", salida: "2027-05-02", noches: 3 },
    ]);
  });
  it("cruza de mes y de año", () => {
    expect(agruparNoches(["2027-12-31", "2028-01-01"])).toEqual([{ entrada: "2027-12-31", salida: "2028-01-02", noches: 2 }]);
  });
});
