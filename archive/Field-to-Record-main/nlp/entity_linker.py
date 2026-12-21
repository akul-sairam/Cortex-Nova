from __future__ import annotations

import re
from dataclasses import dataclass

from .event_segmenter import ClinicalSegment
from .rule_extractor import Dose, Route


@dataclass(frozen=True)
class MedicationEvent:
    name: str
    name_start: int
    name_end: int
    dose: Dose | None
    route: Route | None
    event_time: str | None
    segment: str
    segment_start: int
    segment_end: int
    zone: str = ""


_MED_BOUNDARY_RE = re.compile(r";|,(?!\d)|\b(?:and|but|then)\b", re.IGNORECASE)


def _span_distance(item_start: int, item_end: int, anchor_start: int, anchor_end: int) -> int:
    if item_end <= anchor_start:
        return anchor_start - item_end
    if item_start >= anchor_end:
        return item_start - anchor_end
    return 0


def _nearest(items: list, anchor_start: int, anchor_end: int) -> object | None:
    if not items:
        return None
    return min(items, key=lambda item: _span_distance(item.start, item.end, anchor_start, anchor_end))


def link_medication_events(
    text: str,
    medications: list[tuple[str, int, int]],
    doses: list[Dose],
    routes: list[Route],
    times: list[tuple[str, int, int]],
    segments: list[ClinicalSegment] | None = None,
) -> list[MedicationEvent]:
    if not medications:
        return []

    events = []
    contexts = segments if segments is not None else [
        ClinicalSegment(
            segment_id="segment_001",
            category="MEDICATION",
            text=text,
            start=0,
            end=len(text),
        )
    ]
    for context in contexts:
        segment_medications = [
            item for item in medications
            if context.start <= item[1] and item[2] <= context.end
        ]
        if not segment_medications:
            continue

        segment_doses = [
            item for item in doses
            if context.start <= item.start and item.end <= context.end
        ]
        segment_routes = [
            item for item in routes
            if context.start <= item.start and item.end <= context.end
        ]
        segment_times = [
            item for item in times
            if context.start <= item[1] and item[2] <= context.end
        ]

        # Detect pre-nominal dose pattern ("Gave 4 mg morphine and 500 mg paracetamol")
        # where each dose sits immediately before its own drug name.
        dose_owner: dict[int, int] = {}
        assigned_doses: set[int] = set()
        for med_idx, (_, med_start, _) in enumerate(segment_medications):
            prev_med_end = segment_medications[med_idx - 1][2] if med_idx > 0 else context.start
            preceding = [
                d for d in segment_doses
                if id(d) not in assigned_doses and prev_med_end <= d.start and d.end <= med_start
            ]
            if preceding:
                candidate = preceding[-1]
                gap = text[candidate.end:med_start]
                if re.fullmatch(r"\s*(?:of\s+)?", gap, re.IGNORECASE):
                    dose_owner[med_idx] = id(candidate)
                    assigned_doses.add(id(candidate))

        for index, (name, start, end) in enumerate(segment_medications):
            if index == 0:
                zone_start = context.start
            else:
                prev_end = segment_medications[index - 1][2]
                delims = list(_MED_BOUNDARY_RE.finditer(text, prev_end, start))
                zone_start = delims[-1].end() if delims else (prev_end + start + 1) // 2

            if index + 1 == len(segment_medications):
                zone_end = context.end
            else:
                next_start = segment_medications[index + 1][1]
                delims = list(_MED_BOUNDARY_RE.finditer(text, end, next_start))
                zone_end = delims[0].start() if delims else (end + next_start + 1) // 2

            if index in dose_owner:
                dose: object | None = next(d for d in segment_doses if id(d) == dose_owner[index])
            else:
                dose = _nearest(
                    [
                        item for item in segment_doses
                        if id(item) not in assigned_doses and zone_start <= item.start < zone_end
                    ],
                    start,
                    end,
                )

            route = _nearest(
                [item for item in segment_routes if zone_start <= item.start < zone_end],
                start,
                end,
            )
            if len(segment_times) == 1:
                event_time = segment_times[0][0]
            elif len(segment_times) > 1:
                zone_times = [
                    item for item in segment_times if zone_start <= item[1] < zone_end
                ]
                event_time = zone_times[0][0] if len(zone_times) == 1 else None
            else:
                event_time = None

            events.append(MedicationEvent(
                name=name,
                name_start=start,
                name_end=end,
                dose=dose if isinstance(dose, Dose) else None,
                route=route if isinstance(route, Route) else None,
                event_time=event_time,
                segment=text[context.start:context.end],
                segment_start=context.start,
                segment_end=context.end,
                zone=text[zone_start:zone_end],
            ))
    return events
