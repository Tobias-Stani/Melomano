import os
import asyncio
import httpx
from datetime import datetime
from sqlalchemy.orm import Session

from app.models.album import Album
from app.models.sync_log import SyncLog

DISCOGS_TOKEN    = os.getenv("DISCOGS_TOKEN", "")
DISCOGS_USERNAME = os.getenv("DISCOGS_USERNAME", "")
BASE_URL         = "https://api.discogs.com"
USER_AGENT       = "Melomano/1.0"


def _headers() -> dict:
    return {
        "Authorization": f"Discogs token={DISCOGS_TOKEN}",
        "User-Agent": USER_AGENT,
    }


async def fetch_collection_page(page: int = 1, per_page: int = 100) -> dict:
    url = f"{BASE_URL}/users/{DISCOGS_USERNAME}/collection/folders/0/releases"
    params = {"page": page, "per_page": per_page, "sort": "added", "sort_order": "desc"}
    for attempt in range(4):
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.get(url, headers=_headers(), params=params)
            if resp.status_code == 429:
                wait = int(resp.headers.get("Retry-After", 60))
                await asyncio.sleep(wait)
                continue
            resp.raise_for_status()
            return resp.json()
    raise Exception("Discogs rate limit: demasiados intentos fallidos (429). Esperá un minuto y volvé a intentar.")


def _parse_release(item: dict) -> dict:
    """Extrae los campos relevantes de un item de la coleccion."""
    info     = item.get("basic_information", {})
    formats  = info.get("formats", [])
    fmt_names = ", ".join(f.get("name", "") for f in formats if f.get("name"))
    fmt_desc  = []
    for f in formats:
        fmt_desc.extend(f.get("descriptions", []))
    fmt_type = formats[0].get("name", "") if formats else ""

    genres  = info.get("genres", [])
    styles  = info.get("styles", [])
    genre   = ", ".join(genres + styles) if genres or styles else None

    labels  = info.get("labels", [])
    label   = labels[0].get("name", "") if labels else None

    artists = info.get("artists", [])
    artist  = " / ".join(a.get("name", "").strip() for a in artists) if artists else "Desconocido"

    # Portada — thumb es pequeña, intentamos la imagen completa
    cover_url = info.get("cover_image") or info.get("thumb") or None

    return {
        "discogs_id":  info.get("id"),
        "title":       info.get("title", "Sin titulo"),
        "artist":      artist,
        "year":        info.get("year") or None,
        "genre":       genre,
        "label":       label,
        "cover_url":   cover_url,
        "formats":     fmt_names,
        "format_type": fmt_type,
        "discogs_url": f"https://www.discogs.com/release/{info.get('id')}",
    }


async def sync_collection(db: Session, user_id: int = None) -> SyncLog:
    """Sincroniza toda la coleccion de Discogs para un usuario."""
    log = SyncLog(status="running", source="discogs")
    db.add(log)
    db.commit()
    db.refresh(log)

    added = updated = total = 0

    try:
        page = 1
        while True:
            data      = await fetch_collection_page(page=page, per_page=100)
            releases  = data.get("releases", [])
            pages     = data.get("pagination", {}).get("pages", 1)

            for item in releases:
                total += 1
                parsed = _parse_release(item)
                disc_id = parsed["discogs_id"]
                if not disc_id:
                    continue

                existing = db.query(Album).filter(
                    Album.discogs_id == disc_id, Album.user_id == user_id
                ).first()
                if existing:
                    # Actualiza metadatos pero preserva score/review del usuario
                    existing.title       = parsed["title"]
                    existing.artist      = parsed["artist"]
                    existing.year        = parsed["year"]
                    existing.genre       = parsed["genre"]
                    existing.label       = parsed["label"]
                    existing.cover_url   = parsed["cover_url"] or existing.cover_url
                    existing.formats     = parsed["formats"]
                    existing.format_type = parsed["format_type"]
                    existing.owned       = True
                    existing.synced_at   = datetime.utcnow()
                    updated += 1
                else:
                    album = Album(
                        **parsed,
                        user_id=user_id,
                        owned=True,
                        listened=False,
                        wishlist=False,
                        synced_at=datetime.utcnow(),
                    )
                    db.add(album)
                    added += 1

            db.commit()

            if page >= pages:
                break
            page += 1
            await asyncio.sleep(1)  # Discogs: max 60 req/min

        log.status      = "success"
        log.added       = added
        log.updated     = updated
        log.total       = total
        log.finished_at = datetime.utcnow()
        log.message     = f"Sincronizacion completada: {added} nuevos, {updated} actualizados de {total} total."

    except Exception as e:
        db.rollback()
        log.status      = "error"
        log.message     = str(e)
        log.finished_at = datetime.utcnow()

    db.add(log)
    db.commit()
    db.refresh(log)
    return log


async def fetch_collection_value() -> dict | None:
    """Valor de la colección que calcula Discogs (mínimo, medio y máximo), según ventas reales."""
    if not DISCOGS_TOKEN or not DISCOGS_USERNAME:
        return None
    url = f"{BASE_URL}/users/{DISCOGS_USERNAME}/collection/value"
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.get(url, headers=_headers())
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return None
    return {k: data.get(k) for k in ("minimum", "median", "maximum")}


async def fetch_release_details(discogs_id: int) -> dict | None:
    url = f"{BASE_URL}/releases/{discogs_id}"
    for attempt in range(3):
        async with httpx.AsyncClient(timeout=15) as client:
            try:
                resp = await client.get(url, headers=_headers())
                if resp.status_code == 429:
                    wait = int(resp.headers.get("Retry-After", 30))
                    await asyncio.sleep(wait)
                    continue
                resp.raise_for_status()
                data = resp.json()
                break
            except Exception:
                return None
    else:
        return None

    images    = data.get("images", [])
    tracklist = data.get("tracklist", [])
    videos    = data.get("videos", [])
    community = data.get("community", {})
    rating    = community.get("rating", {})

    # Metadatos básicos (útiles para resolver un release por URL)
    artists     = data.get("artists", [])
    artist_name = " / ".join(a.get("name", "").strip() for a in artists) if artists else "Desconocido"
    labels      = data.get("labels", [])
    label_name  = labels[0].get("name", "") if labels else None
    formats     = data.get("formats", [])
    format_type = formats[0].get("name", "") if formats else None
    genres      = data.get("genres", [])
    styles      = data.get("styles", [])
    genre       = ", ".join(genres + styles) if (genres or styles) else None
    primary_img = next((img.get("uri") for img in images if img.get("type") == "primary"), None) or (images[0].get("uri") if images else None)

    return {
        # Metadatos básicos del release
        "title":       data.get("title"),
        "artist":      artist_name,
        "year":        data.get("year"),
        "genre":       genre,
        "label":       label_name,
        "format_type": format_type,
        "cover_url":   primary_img,
        "discogs_url": f"https://www.discogs.com/release/{discogs_id}",
        # Extras
        "images":    [{"url": img.get("uri"), "type": img.get("type")} for img in images if img.get("uri")],
        "tracklist": [{"pos": t.get("position", ""), "title": t.get("title", ""), "duration": t.get("duration", "")} for t in tracklist],
        "notes":     data.get("notes"),
        "country":   data.get("country"),
        "released":  data.get("released"),
        "videos":    [{"url": v.get("uri"), "title": v.get("title", "")} for v in videos if v.get("uri")],
        "rating_avg":   rating.get("average"),
        "rating_count": rating.get("count"),
        "community_have": community.get("have"),
        "community_want": community.get("want"),
        "lowest_price":   data.get("lowest_price"),
        "num_for_sale":   data.get("num_for_sale"),
    }


async def search_by_barcode(barcode: str) -> list[dict]:
    """Busca un release por código de barras."""
    url    = f"{BASE_URL}/database/search"
    params = {"barcode": barcode, "per_page": 5}
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.get(url, headers=_headers(), params=params)
        resp.raise_for_status()
        results = resp.json().get("results", [])

    out = []
    for r in results:
        parts  = r.get("title", "").split(" - ", 1)
        artist = parts[0].strip() if len(parts) > 1 else ""
        title  = parts[1].strip() if len(parts) > 1 else parts[0].strip()
        out.append({
            "discogs_id":  r.get("id"),
            "title":       title,
            "artist":      artist,
            "year":        r.get("year"),
            "genre":       ", ".join(r.get("genre", []) + r.get("style", [])),
            "label":       r.get("label", [None])[0] if r.get("label") else None,
            "cover_url":   r.get("cover_image") or r.get("thumb"),
            "format_type": r.get("format", [None])[0] if r.get("format") else None,
            "discogs_url": f"https://www.discogs.com/release/{r.get('id')}",
        })
    return out


async def search_discogs(query: str, search_type: str = "release") -> list[dict]:
    """Busca en el catalogo de Discogs."""
    url    = f"{BASE_URL}/database/search"
    params = {"q": query, "type": search_type, "per_page": 10}
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.get(url, headers=_headers(), params=params)
        resp.raise_for_status()
        results = resp.json().get("results", [])

    out = []
    for r in results:
        artist, sep, title = r.get("title", "").partition(" - ")
        if not sep:
            artist, title = "", artist
        out.append({
            "discogs_id": r.get("id"),
            "title":      title,
            "artist":     artist,
            "year":       r.get("year"),
            "genre":      ", ".join(r.get("genre", []) + r.get("style", [])),
            "label":      r.get("label", [None])[0] if r.get("label") else None,
            "cover_url":  r.get("cover_image") or r.get("thumb"),
            "format_type": r.get("format", [None])[0] if r.get("format") else None,
            "discogs_url": f"https://www.discogs.com/release/{r.get('id')}",
        })
    return out
