// Shared swipeable carousel — one thing at a time, with Previous /
// Next buttons, clickable dots, touch swipe on mobile and arrow keys
// on desktop. Pattern taken from the Exam Prep dashboard redesign
// (cfa-level-i-prep, commit c2b3db4): 50px swipe threshold, focusable
// region, aria-roledescription="carousel".
//
// All items stay mounted; only the active one is shown. That keeps
// form state (e.g. an unlocked vault passphrase) intact when the user
// swipes away and back. Presentation only — no data or logic lives here.

"use client";

import { useRef, useState, type ReactNode } from "react";

export interface CarouselItem {
  /** Short label shown in the header, e.g. "Encrypted vault". */
  title: string;
  body: ReactNode;
}

export default function Carousel({
  items,
  label,
  hint = "Swipe on mobile, or use Next →",
}: {
  items: CarouselItem[];
  /** Accessible label for the whole carousel, e.g. "Your pillars". */
  label: string;
  hint?: string;
}) {
  const [idx, setIdx] = useState(0);
  const touchXRef = useRef<number | null>(null);
  const last = Math.max(items.length - 1, 0);
  const next = () => setIdx((i) => Math.min(i + 1, last));
  const prev = () => setIdx((i) => Math.max(i - 1, 0));

  function onTouchStart(e: React.TouchEvent) {
    touchXRef.current = e.touches[0].clientX;
  }
  function onTouchEnd(e: React.TouchEvent) {
    if (touchXRef.current === null) return;
    const dx = e.changedTouches[0].clientX - touchXRef.current;
    touchXRef.current = null;
    if (Math.abs(dx) < 50) return;
    if (dx < 0) next();
    else prev();
  }
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      next();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      prev();
    }
  }

  if (items.length === 0) return null;
  const active = items[idx];

  return (
    <div className="ks-carousel" data-testid="carousel" data-carousel-label={label}>
      <div className="ks-carousel-head">
        <h2 className="ks-carousel-title">
          {active.title} — {idx + 1} of {items.length}
        </h2>
        <span className="ks-carousel-hint">{hint}</span>
      </div>
      <div
        className="ks-carousel-region"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-roledescription="carousel"
        aria-label={`${label} — ${active.title}, ${idx + 1} of ${items.length}`}
      >
        {items.map((item, i) => (
          <div
            key={item.title}
            hidden={i !== idx}
            aria-hidden={i !== idx}
            data-carousel-panel={item.title}
          >
            {item.body}
          </div>
        ))}
      </div>
      <div className="ks-carousel-nav">
        <button
          type="button"
          className="btn-secondary ks-carousel-btn"
          onClick={prev}
          disabled={idx === 0}
          aria-label={`Previous — ${label}`}
          data-testid="carousel-prev"
        >
          ← Previous
        </button>
        <div
          className="ks-carousel-dots"
          role="tablist"
          aria-label={`Choose ${label.toLowerCase()}`}
        >
          {items.map((item, i) => (
            <button
              key={item.title}
              type="button"
              className={`ks-dot${i === idx ? " active" : ""}`}
              onClick={() => setIdx(i)}
              aria-label={`${item.title} — ${i + 1} of ${items.length}`}
              aria-current={i === idx ? "true" : undefined}
              data-testid="carousel-dot"
            >
              <span aria-hidden="true" />
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn-primary ks-carousel-btn"
          onClick={next}
          disabled={idx === last}
          aria-label={`Next — ${label}`}
          data-testid="carousel-next"
        >
          Next →
        </button>
      </div>
    </div>
  );
}
