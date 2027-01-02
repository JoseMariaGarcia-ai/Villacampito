import { createHmac } from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({ getDb: async () => null }));

import { eventosDelAviso, firmaValida, textoMensajeMeta, esFueraDeVentana, idInternoDeWamid } from "./whatsappMeta";

const aviso = (field: string, value: any) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field, value }] }] });

describe("avisos de Meta", () => {
  it("lee los mensajes de clientes con su nombre", () => {
    const ev = eventosDelAviso(
      aviso("messages", {
        metadata: { phone_number_id: "111", display_phone_number: "34640723374" },
        contacts: [{ wa_id: "34629541073", profile: { name: "José" } }],
        messages: [{ from: "34629541073", id: "wamid.A", timestamp: "1767350000", type: "text", text: { body: "Hola" } }],
      }),
      "111"
    );
    expect(ev).toEqual([
      { tipo: "cliente", telefono: "34629541073", nombre: "José", texto: "Hola", id: "wamid.A", segundos: 1767350000, numeroNegocio: "34640723374" },
    ]);
  });
  it("ignora los de otro número, los estados y los mensajes sin texto", () => {
    expect(eventosDelAviso(aviso("messages", { metadata: { phone_number_id: "222" }, messages: [{ from: "1", id: "x", type: "text", text: { body: "a" } }] }), "111")).toEqual([]);
    expect(eventosDelAviso(aviso("messages", { metadata: { phone_number_id: "111" }, statuses: [{ id: "x", status: "read" }] }), "111")).toEqual([]);
    expect(eventosDelAviso(aviso("messages", { metadata: { phone_number_id: "111" }, messages: [{ from: "1", id: "x", type: "reaction" }] }), "111")).toEqual([]);
    expect(eventosDelAviso({ object: "page", entry: [] }, "111")).toEqual([]);
  });
  it("lee lo escrito desde la app del móvil (coexistencia) como humano", () => {
    const ev = eventosDelAviso(
      aviso("smb_message_echoes", {
        metadata: { phone_number_id: "111" },
        message_echoes: [{ from: "34640723374", to: "34629541073", id: "wamid.B", timestamp: "1767350001", type: "text", text: { body: "Te llamo" } }],
      }),
      "111"
    );
    expect(ev).toEqual([{ tipo: "humano", telefono: "34629541073", texto: "Te llamo", id: "wamid.B", segundos: 1767350001 }]);
  });
  it("adjuntos: el pie si lo hay y si no la etiqueta", () => {
    expect(textoMensajeMeta({ type: "image", image: { caption: "mira" } })).toBe("mira");
    expect(textoMensajeMeta({ type: "image", image: {} })).toBe("[imagen]");
    expect(textoMensajeMeta({ type: "audio", audio: {} })).toBe("[audio]");
    expect(textoMensajeMeta({ type: "button", button: { text: "Sí" } })).toBe("Sí");
    expect(textoMensajeMeta({ type: "interactive", interactive: { button_reply: { title: "Reservar" } } })).toBe("Reservar");
  });
  it("reconoce el error de fuera de las 24 horas", () => {
    expect(esFueraDeVentana({ codigo: 131047 })).toBe(true);
    expect(esFueraDeVentana({ message: "Re-engagement message" })).toBe(true);
    expect(esFueraDeVentana({ codigo: 100 })).toBe(false);
  });
});

describe("firma de los avisos", () => {
  afterEach(() => {
    delete process.env.META_WA_APP_SECRET;
  });
  it("acepta la firma buena y rechaza el resto", () => {
    process.env.META_WA_APP_SECRET = "secreto-prueba";
    const cuerpo = Buffer.from('{"object":"whatsapp_business_account"}');
    const firma = "sha256=" + createHmac("sha256", "secreto-prueba").update(cuerpo).digest("hex");
    expect(firmaValida(cuerpo, firma)).toBe(true);
    expect(firmaValida(Buffer.from("otro"), firma)).toBe(false);
    expect(firmaValida(cuerpo, "sha256=00")).toBe(false);
    expect(firmaValida(cuerpo, undefined)).toBe(false);
  });
  it("sin secreto no acepta nada", () => {
    const cuerpo = Buffer.from("{}");
    expect(firmaValida(cuerpo, "sha256=" + createHmac("sha256", "").update(cuerpo).digest("hex"))).toBe(false);
  });
});

describe("identificador interno del wamid", () => {
  const wamid = (stanza: string, tel = "34629541073") =>
    "wamid." + Buffer.concat([Buffer.from([0x1c, 0x18, tel.length]), Buffer.from(tel), Buffer.from([0x15, 0x02, 0x00, 0x12, 0x18, stanza.length]), Buffer.from(stanza), Buffer.from([0x00])]).toString("base64");
  it("saca el id que ve Baileys", () => {
    expect(idInternoDeWamid(wamid("3EB0A1B2C3D4E5F6A7B8"))).toBe("3EB0A1B2C3D4E5F6A7B8");
    expect(idInternoDeWamid(wamid("3A7F00112233445566778899AABBCCDD", "447911123456"))).toBe("3A7F00112233445566778899AABBCCDD");
  });
  it("si no puede, deja el wamid o el id tal cual", () => {
    expect(idInternoDeWamid("wamid.zzz")).toBe("wamid.zzz");
    expect(idInternoDeWamid("3EB0ABC")).toBe("3EB0ABC");
  });
});

describe("mensajes no entregados", () => {
  it("lee los estados «failed» con su motivo", () => {
    const ev = eventosDelAviso(
      aviso("messages", {
        metadata: { phone_number_id: "111" },
        statuses: [
          { id: "wamid.C", status: "failed", recipient_id: "34629541073", errors: [{ code: 131047, title: "Re-engagement message" }] },
          { id: "wamid.D", status: "delivered", recipient_id: "34629541073" },
        ],
      }),
      "111"
    );
    expect(ev).toEqual([{ tipo: "fallido", telefono: "34629541073", id: "wamid.C", codigo: 131047, motivo: "Re-engagement message" }]);
  });
});
