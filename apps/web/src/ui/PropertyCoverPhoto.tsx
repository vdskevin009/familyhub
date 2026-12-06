import { useEffect, useRef, useState } from "react";
import { fetchPropertyCover } from "../property-api";
import type { PropertyCard } from "../property-api";
import type { WorkerConfig } from "../types";
import { ListingPhoto } from "./ListingPhoto";

export function PropertyCoverPhoto({ card, config, version, refresh }: {
  card: PropertyCard; config: WorkerConfig; version?: string; refresh: number;
}) {
  if (!version) return <ListingPhoto key={card.primaryPhoto?.url} photo={card.primaryPhoto} label={card.address} kind="property" />;
  return <SavedCover key={JSON.stringify([config.Endpoint, config.ApiKey, version, refresh])} card={card} config={config} />;
}

function SavedCover({ card, config }: { card: PropertyCard; config: WorkerConfig }) {
  const frame = useRef<HTMLElement>(null);
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  const { Endpoint, ApiKey } = config;
  const { listingId } = card;

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    const load = () => {
      void fetchPropertyCover({ Endpoint, ApiKey }, listingId, controller.signal)
        .then(photo => {
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(photo);
          setSource(objectUrl);
        })
        .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    };
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    }, { rootMargin: "200px" });
    if (frame.current) observer.observe(frame.current);
    return () => {
      observer.disconnect();
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [Endpoint, ApiKey, listingId]);

  if (failed) return <ListingPhoto key={card.primaryPhoto?.url} photo={card.primaryPhoto} label={card.address} kind="property" />;
  return <figure className="property-photo" ref={frame} aria-busy={!source}>
    {source ? <img src={source} alt={"Cover photo · " + card.address} onError={() => setFailed(true)} />
      : <span className="listing-photo-loading">Loading photo…</span>}
  </figure>;
}

export function PropertyCoverEditor({ version, save }: {
  version?: string; save: (photo: string | null) => Promise<void>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  async function change(file: File | null) {
    setPending(true);
    setError("");
    setStatus("");
    try {
      await save(file ? await preparePhoto(file) : null);
      setStatus(file ? "Cover photo saved." : "Cover photo removed.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Cover photo change could not be confirmed.");
    } finally {
      setPending(false);
    }
  }

  return <div className="property-cover-editor">
    <div className="property-cover-actions">
      <input ref={picker} type="file" aria-label="Cover photo file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file && !pending) void change(file);
      }} />
      <button ref={choose} type="button" className="button" aria-disabled={pending} onClick={() => {
        if (!pending) picker.current?.click();
      }}>{version ? "Replace cover photo" : "Add cover photo"}</button>
      {version && <button type="button" className="button secondary" disabled={pending} onClick={() => {
        choose.current?.focus();
        void change(null);
      }}>Remove cover photo</button>}
    </div>
    {(pending || status) && <small role="status">{pending ? "Saving cover photo…" : status}</small>}
    {error && <p role="alert" className="property-error">{error}</p>}
  </div>;
}

async function preparePhoto(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20_000_000) {
    throw Error("Choose a JPG, PNG or WebP photo up to 20 MB.");
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw Error("This photo could not be opened."); });
  try {
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw Error("This browser could not resize the photo.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL("image/jpeg", 0.8);
    const prefix = "data:image/jpeg;base64,";
    if (!encoded.startsWith(prefix) || encoded.length - prefix.length > 1_333_336) {
      throw Error("This photo could not be resized. Choose a smaller image.");
    }
    return encoded.slice(prefix.length);
  } finally {
    bitmap.close();
  }
}
