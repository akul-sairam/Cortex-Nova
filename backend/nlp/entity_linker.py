from __future__ import annotations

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


def _nearest(items: list, anchor: int) -> object | None:
    if not items:
        return None
    return min(items, key=lambda item: abs((item.start - anchor)))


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

        for index, (name, start, end) in enumerate(segment_medications):
            zone_start = (
                context.start
                if index == 0
                else (segment_medications[index - 1][2] + start + 1) // 2
            )
            zone_end = (
                context.end
                if index + 1 == len(segment_medications)
                else (end + segment_medications[index + 1][1] + 1) // 2
            )
            dose = _nearest(
                [item for item in segment_doses if zone_start <= item.start < zone_end],
                start,
            )
            route = _nearest(
                [item for item in segment_routes if zone_start <= item.start < zone_end],
                start,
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
            ))
    return events

