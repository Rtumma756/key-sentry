// Shared swipeable carousel — one thing at a time, with Previous /
// Next buttons, clickable dots, pointer drag (mouse, trackpad, touch,
// pen), and arrow keys on desktop. Pattern taken from the Exam Prep
// dashboard redesign (cfa-level-i-prep, commit c2b3db4): 50px swipe
// threshold, focusable region, aria-roledescription="carousel".
//
// Pointer Events cover mouse and touch in one path (touch-action:
// pan-y in CSS lets vertical page scroll through while horizontal
// drags come to us). A drag that moves more than a few pixels
// suppresses the click that follows it, so dragging across a link or
// a <summary> never activates it. While a drag is in progress the
// region sets user-select: none, so dragging never selects text.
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

/** Pixels of horizontal movement that count as a swipe. */
const SWIPE_THRESHOLD = 50;
/** Pixels of movement that count as a drag (suppresses the click). */
const DRAG_THRESHOLD = 8;

export default function Carousel({
  items,
  label,
  hint = "Drag or swipe, or use Next →",
}: {
  items: CarouselItem[];
  /** Accessible label for the whole carousel, e.g. "Your pillars". */
  label: string;
  hint?: string;
}) {
  const [idx, setIdx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; dx: number } | null>(null);
  const suppressClickRef = useRef(false);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const last = Math.max(items.length - 1, 0);
  const next = () => setIdx((i) => Math.min(i + 1, last));
  const prev = () => setIdx((i) => Math.max(i - 1, 0));

  function onPointerDown(e: React.PointerEvent) {
    // Primary button / touch contact only — right-clicks and
    // multi-touch gestures stay untouched. No pointer capture here:
    // capturing on every press would retarget the following click
    // to the region and break <summary> toggles and links inside a
    // slide. Capture starts only once a real drag begins (below).
    if (e.pointerType === "mouse" && e.button !== 0) return;
    dragRef.current = { startX: e.clientX, dx: 0 };
  }
  function onPointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (drag === null) return;
    drag.dx = e.clientX - drag.startX;
    if (Math.abs(drag.dx) > DRAG_THRESHOLD) {
      // A real drag: capture the pointer so moves keep arriving
      // even if it leaves the region, stop text selection, and
      // swallow the click that follows the drag.
      if (!dragging) {
        setDragging(true);
        try {
          regionRef.current?.setPointerCapture(e.pointerId);
        } catch {
          // Pointer already gone (e.g. cancelled) — endDrag cleans up.
        }
      }
      suppressClickRef.current = true;
    }
  }
  function endDrag() {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (drag === null) return;
    if (Math.abs(drag.dx) >= SWIPE_THRESHOLD) {
      if (drag.dx < 0) next();
      else prev();
    }
  }
  function onClickCapture(e: React.MouseEvent) {
    // A real drag just ended on a link / <summary> inside a slide:
    // swallow the click so dragging never activates it. A plain
    // click (no drag) passes through untouched.
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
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
        ref={regionRef}
        className="ks-carousel-region"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={onClickCapture}
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-roledescription="carousel"
        aria-label={`${label} — ${active.title}, ${idx + 1} of ${items.length}`}
        style={{
          userSelect: dragging ? "none" : undefined,
          cursor: dragging ? "grabbing" : "grab",
        }}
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
