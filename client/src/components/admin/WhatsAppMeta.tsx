// client/src/components/admin/WhatsAppMeta.tsx
// Conexión del número de la villa con la API oficial de WhatsApp (Meta), en
// modo coexistencia: el número sigue en la app WhatsApp Business del móvil.
// El botón abre el registro integrado oficial de Meta (Embedded Signup).
import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Copy, Loader2, ShieldCheck } from "lucide-react";

declare global {
  interface Window {
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

const VERSION_SDK = "v24.0";

let cargaSdk: Promise<void> | null = null;

/** Carga el SDK de JavaScript de Meta una sola vez (con tiempo límite; si falla, se puede reintentar). */
function cargarSdk(appId: string): Promise<void> {
  if (window.FB) return Promise.resolve();
  if (cargaSdk) return cargaSdk;
  cargaSdk = new Promise<void>((resolve, reject) => {
    const fallo = (msg: string) => {
      document.getElementById("facebook-jssdk")?.remove();
      cargaSdk = null;
      reject(new Error(msg));
    };
    const limite = setTimeout(() => fallo("El SDK de Meta tarda demasiado en cargar (¿un bloqueador de anuncios?)."), 15_000);
    window.fbAsyncInit = () => {
      clearTimeout(limite);
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: VERSION_SDK });
      resolve();
    };
    document.getElementById("facebook-jssdk")?.remove();
    const s = document.createElement("script");
    s.id = "facebook-jssdk";
    s.async = true;
    s.defer = true;
    s.crossOrigin = "anonymous";
    s.src = "https://connect.facebook.net/es_ES/sdk.js";
    s.onerror = () => {
      clearTimeout(limite);
      fallo("No se ha podido cargar el SDK de Meta (¿un bloqueador de anuncios?).");
    };
    document.body.appendChild(s);
  });
  return cargaSdk;
}

export default function WhatsAppMeta({ password }: { password: string }) {
  const utils = trpc.useUtils();
  const estado = trpc.whatsapp.metaEstado.useQuery({ password }, { refetchInterval: 30_000 });
  const completar = trpc.whatsapp.metaCompletarRegistro.useMutation({
    onSuccess: (r) => {
      toast.success(`WhatsApp conectado por la API oficial${r.numero ? `: ${r.numero}` : ""}`);
      utils.whatsapp.metaEstado.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const activar = trpc.whatsapp.metaActivar.useMutation({
    onSuccess: () => {
      utils.whatsapp.metaEstado.invalidate();
      utils.whatsapp.status.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const [abriendo, setAbriendo] = useState(false);
  const sesion = useRef<{ wabaId?: string; telefonoId?: string; code?: string }>({});
  const esperaIds = useRef<ReturnType<typeof setTimeout> | null>(null);
  const e = estado.data;

  // El SDK se carga al abrir el panel, para que la ventana de Meta se abra
  // directamente del clic (Safari bloquea las que se abren más tarde).
  useEffect(() => {
    if (e?.appId && !e.conectado) cargarSdk(e.appId).catch(() => undefined);
  }, [e?.appId, e?.conectado]);

  // Lo último siempre a mano (el escuchador de mensajes se registra una sola vez).
  const enviarRef = useRef<(datos: { code: string; wabaId?: string; telefonoId?: string }) => void>(() => undefined);
  enviarRef.current = (datos) => completar.mutate({ password, ...datos });

  // Meta manda los identificadores de la cuenta y del número por un mensaje de la ventana.
  useEffect(() => {
    const alRecibir = (ev: MessageEvent) => {
      let host = "";
      try {
        host = new URL(ev.origin).hostname;
      } catch {
        return;
      }
      if (!/(^|\.)facebook\.com$/.test(host)) return;
      let datos: any = ev.data;
      try {
        if (typeof datos === "string") datos = JSON.parse(datos);
      } catch {
        return;
      }
      if (datos?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (String(datos.event).startsWith("FINISH")) {
        sesion.current.wabaId = datos.data?.waba_id;
        sesion.current.telefonoId = datos.data?.phone_number_id;
        terminar(true);
      } else if (datos.event === "CANCEL") {
        setAbriendo(false);
        toast.message(datos.data?.current_step ? `Registro cancelado en el paso «${datos.data.current_step}».` : "Registro cancelado.");
      } else if (datos.event === "ERROR") {
        setAbriendo(false);
        toast.error(datos.data?.error_message || "Meta ha devuelto un error en el registro.");
      }
    };
    window.addEventListener("message", alRecibir);
    return () => window.removeEventListener("message", alRecibir);
  }, []);

  // Se completa cuando han llegado el código y los identificadores (en cualquier
  // orden). Si los identificadores no llegan en 8 s, se manda solo el código y el
  // servidor los saca de Meta.
  function terminar(conIds = false) {
    const { code, wabaId, telefonoId } = sesion.current;
    if (!code) return;
    if (!conIds && !(wabaId && telefonoId)) {
      if (!esperaIds.current) esperaIds.current = setTimeout(() => terminar(true), 8_000);
      return;
    }
    if (esperaIds.current) clearTimeout(esperaIds.current);
    esperaIds.current = null;
    sesion.current = {};
    setAbriendo(false);
    enviarRef.current({ code, wabaId, telefonoId });
  }

  const conectar = async () => {
    if (!e) return;
    setAbriendo(true);
    sesion.current = {};
    try {
      await cargarSdk(e.appId);
      window.FB.login(
        (resp: any) => {
          const code = resp?.authResponse?.code;
          if (!code) {
            setAbriendo(false);
            return;
          }
          sesion.current.code = code;
          terminar();
        },
        {
          config_id: e.configId,
          response_type: "code",
          override_default_response_type: true,
          extras: {
            setup: {},
            // Coexistencia: conectar el número que ya usa la app WhatsApp Business.
            featureType: "whatsapp_business_app_onboarding",
            sessionInfoVersion: "3",
          },
        }
      );
    } catch (err: any) {
      setAbriendo(false);
      toast.error(err?.message ?? "No se ha podido abrir el registro de Meta");
    }
  };

  const copiar = (texto: string) => navigator.clipboard.writeText(texto).then(() => toast.success("Copiado"), () => undefined);

  if (estado.isLoading || !e) return null;

  return (
    <div className="px-6 py-4 border-b border-gray-100 bg-gray-50/60 text-sm">
      <p className="font-medium text-gray-800 flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-green-600" /> API oficial de WhatsApp (Meta)
        {e.activo ? (
          <span className="text-xs text-green-700 bg-green-100 rounded px-2 py-0.5">En uso</span>
        ) : e.conectado ? (
          <span className="text-xs text-amber-700 bg-amber-100 rounded px-2 py-0.5">Conectada, sin activar</span>
        ) : (
          <span className="text-xs text-gray-600 bg-gray-200 rounded px-2 py-0.5">Sin conectar</span>
        )}
      </p>

      {!e.conectado ? (
        <div className="mt-2 space-y-2">
          <p className="text-gray-600">
            Conecta el número de la villa que ya usas en la app WhatsApp Business. Seguirá funcionando igual en el móvil.
            En la ventana de Meta elige la opción de <b>conectar tu app WhatsApp Business</b>; si te pide registrar el número
            de nuevo o pasarlo a la API (dejaría de funcionar en el móvil), cancela.
          </p>
          {!e.secretoApp && (
            <p className="text-xs text-red-600">Antes falta poner el secreto de la app en Railway (variable META_WA_APP_SECRET).</p>
          )}
          <button
            type="button"
            onClick={conectar}
            disabled={abriendo || completar.isPending || !e.secretoApp}
            className="inline-flex items-center gap-2 bg-[#25D366] text-white px-4 py-2 rounded-lg disabled:opacity-50"
          >
            {(abriendo || completar.isPending) && <Loader2 className="w-4 h-4 animate-spin" />} Conectar WhatsApp
          </button>
        </div>
      ) : (
        <div className="mt-2 space-y-2 text-gray-600">
          {e.conversacionesSinTelefono > 0 && !e.activo && (
            <p className="text-xs text-amber-700">
              Hay {e.conversacionesSinTelefono} chats antiguos de WhatsApp sin teléfono conocido: si esos clientes vuelven a escribir
              con la API oficial, saldrán como chat nuevo (sin el historial ni los ajustes de IA de ese chat).
            </p>
          )}
          <p>
            Número conectado: <b>{e.numero ?? "—"}</b>
            {e.ultimoAviso ? ` · último aviso de Meta: ${new Date(e.ultimoAviso).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })}` : " · aún no ha llegado ningún aviso de Meta"}
          </p>
          {!e.tokenPermanente && (
            <p className="text-xs text-amber-700">
              El acceso de esta conexión caduca a los 60 días: hay que poner un token permanente (variable META_WA_TOKEN).
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {e.activo ? (
              <button
                type="button"
                disabled={activar.isPending}
                onClick={() => {
                  if (window.confirm("¿Dejar de usar la API oficial? WhatsApp se quedará parado: FlavIA no contestará y los avisos irán solo por correo."))
                    activar.mutate({ password, activo: false });
                }}
                className="border border-gray-300 px-3 py-1.5 rounded-lg disabled:opacity-50"
              >
                Pausar WhatsApp
              </button>
            ) : (
              <button
                type="button"
                disabled={activar.isPending || !e.ultimoAviso}
                onClick={() => {
                  if (window.confirm("¿Usar la API oficial? FlavIA y el panel enviarán y recibirán por Meta.")) {
                    activar.mutate({ password, activo: true });
                  }
                }}
                className="bg-[#25D366] text-white px-3 py-1.5 rounded-lg disabled:opacity-50"
                title={e.ultimoAviso ? "" : "Primero tiene que llegar algún aviso de Meta"}
              >
                Usar la API oficial
              </button>
            )}
          </div>
        </div>
      )}

      <details className="mt-3 text-xs text-gray-500">
        <summary className="cursor-pointer">Datos para configurar los avisos en Meta</summary>
        <div className="mt-2 space-y-1">
          <p className="flex items-center gap-2 flex-wrap">
            URL de devolución de llamada: <span className="font-mono break-all">{e.urlAvisos}</span>
            <button type="button" onClick={() => copiar(e.urlAvisos)} className="underline inline-flex items-center gap-1">
              <Copy className="w-3 h-3" /> Copiar
            </button>
          </p>
          {e.tokenVerificacion && (
            <p className="flex items-center gap-2 flex-wrap">
              Token de verificación: <span className="font-mono break-all">{e.tokenVerificacion}</span>
              <button type="button" onClick={() => copiar(e.tokenVerificacion!)} className="underline inline-flex items-center gap-1">
                <Copy className="w-3 h-3" /> Copiar
              </button>
            </p>
          )}
          <p>Campos a suscribir: messages, smb_message_echoes.</p>
        </div>
      </details>
    </div>
  );
}
