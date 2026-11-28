"""Golden-master characterization tests for Adobe Stock and Shutterstock category mappers."""

from __future__ import annotations

import pytest

from src.metadata.categories.for_adobestock import map_to_adobe_stock_category
from src.metadata.categories.for_shutterstock import (
    map_to_shutterstock_category,
    map_to_shutterstock_category_video,
)

ADOBE_STOCK_21_CASES = [
    ("1", ["animal", "wildlife"]),
    ("2", ["building", "architecture"]),
    ("3", ["business", "finance"]),
    ("4", ["drink", "coffee"]),
    ("5", ["environment", "ecology"]),
    ("6", ["emotion", "psychology"]),
    ("7", ["food", "cuisine"]),
    ("8", ["graphic", "abstract"]),
    ("9", ["hobby", "leisure"]),
    ("10", ["industry", "factory"]),
    ("11", ["landscape", "mountain"]),
    ("12", ["lifestyle", "routine"]),
    ("13", ["people", "portrait"]),
    ("14", ["plant", "flower"]),
    ("15", ["culture", "religion"]),
    ("16", ["science", "laboratory"]),
    ("17", ["social", "protest"]),
    ("18", ["sport", "athletic"]),
    ("19", ["digital", "computer"]),
    ("20", ["transport", "vehicle"]),
    ("21", ["tourism", "vacation"]),
]

SHUTTERSTOCK_IMAGE_26_CASES = [
    ("Abstract", ["geometric", "minimal"]),
    ("Animals/Wildlife", ["animal", "wildlife"]),
    ("Arts", ["painting", "sculpture"]),
    ("Backgrounds/Textures", ["wallpaper", "backdrop"]),
    ("Beauty/Fashion", ["beauty", "fashion"]),
    ("Buildings/Landmarks", ["landmark", "monument"]),
    ("Business/Finance", ["business", "finance"]),
    ("Celebrities", ["celebrity", "performer"]),
    ("Education", ["education", "classroom"]),
    ("Food and drink", ["food", "cuisine"]),
    ("Healthcare/Medical", ["medical", "hospital"]),
    ("Holidays", ["holiday", "christmas"]),
    ("Industrial", ["industrial", "manufacturing"]),
    ("Interiors", ["interior", "furniture"]),
    ("Miscellaneous", ["miscellaneous", "assorted"]),
    ("Nature", ["wilderness", "scenic"]),
    ("Objects", ["object", "item"]),
    ("Parks/Outdoor", ["park", "playground"]),
    ("People", ["people", "portrait"]),
    ("Religion", ["religion", "worship"]),
    ("Science", ["science", "chemistry"]),
    ("Signs/Symbols", ["symbol", "emblem"]),
    ("Sports/Recreation", ["sport", "athlete"]),
    ("Technology", ["technology", "computer"]),
    ("Transportation", ["transportation", "vehicle"]),
    ("Vintage", ["vintage", "antique"]),
]

SHUTTERSTOCK_VIDEO_19_CASES = [
    ("Animals/Wildlife", ["animal", "wildlife"]),
    ("Arts", ["painting", "sculpture"]),
    ("Backgrounds/Textures", ["wallpaper", "backdrop"]),
    ("Buildings/Landmarks", ["landmark", "monument"]),
    ("Business/Finance", ["business", "finance"]),
    ("Education", ["education", "classroom"]),
    ("Food and drink", ["food", "cuisine"]),
    ("Healthcare/Medical", ["medical", "hospital"]),
    ("Holidays", ["holiday", "christmas"]),
    ("Industrial", ["industrial", "manufacturing"]),
    ("Nature", ["wilderness", "scenic"]),
    ("Objects", ["object", "item"]),
    ("People", ["people", "portrait"]),
    ("Religion", ["religion", "worship"]),
    ("Science", ["science", "chemistry"]),
    ("Signs/Symbols", ["symbol", "emblem"]),
    ("Sports/Recreation", ["sport", "athlete"]),
    ("Technology", ["technology", "computer"]),
    ("Transportation", ["transportation", "vehicle"]),
]


@pytest.mark.parametrize(("expected_id", "tags"), ADOBE_STOCK_21_CASES)
def test_adobe_stock_maps_all_21_categories(expected_id: str, tags: list[str]) -> None:
    assert len(ADOBE_STOCK_21_CASES) == 21
    assert map_to_adobe_stock_category("", "", tags) == expected_id


def test_adobe_stock_scoring_weights_and_zero_score() -> None:
    # Title match (+5) outweighs a single keyword match (+3)
    assert map_to_adobe_stock_category("Fresh coffee cup", "", ["mountain"]) == "4"
    # Two keyword matches (+6) outweigh a single title match (+5)
    assert map_to_adobe_stock_category("Fresh coffee cup", "", ["mountain", "landscape"]) == "11"
    # Description match (+1) breaks zero-score ties
    assert map_to_adobe_stock_category("", "Delicious meal served hot", []) == "7"
    # Case-insensitive matching
    assert map_to_adobe_stock_category("WILDLIFE", "", []) == "1"
    # Unmatched text returns empty string
    assert map_to_adobe_stock_category("zzz", "qqq", ["xxx"]) == ""


@pytest.mark.parametrize(("expected_name", "tags"), SHUTTERSTOCK_IMAGE_26_CASES)
def test_shutterstock_image_maps_all_26_categories(expected_name: str, tags: list[str]) -> None:
    assert len(SHUTTERSTOCK_IMAGE_26_CASES) == 26
    assert map_to_shutterstock_category("", "", tags) == expected_name


def test_shutterstock_image_scoring_weights_and_zero_score() -> None:
    assert map_to_shutterstock_category("Modern chemistry lab", "", ["mountain"]) == "Science"
    assert (
        map_to_shutterstock_category("Modern chemistry lab", "", ["vehicle", "car"])
        == "Transportation"
    )
    assert map_to_shutterstock_category("", "Warm antique radio", []) == "Vintage"
    assert map_to_shutterstock_category("zzz", "qqq", ["xxx"]) == ""


@pytest.mark.parametrize(("expected_name", "tags"), SHUTTERSTOCK_VIDEO_19_CASES)
def test_shutterstock_video_maps_all_19_categories(expected_name: str, tags: list[str]) -> None:
    assert len(SHUTTERSTOCK_VIDEO_19_CASES) == 19
    assert map_to_shutterstock_category_video("", "", tags) == expected_name


@pytest.mark.parametrize(
    "image_only_tags",
    [
        ["geometric", "minimal"],
        ["beauty", "fashion"],
        ["celebrity", "performer"],
        ["interior", "furniture"],
        ["miscellaneous", "assorted"],
        ["park", "playground"],
        ["vintage", "antique"],
    ],
)
def test_shutterstock_video_excludes_image_only_categories_and_defaults_to_nature(
    image_only_tags: list[str],
) -> None:
    assert map_to_shutterstock_category_video("", "", image_only_tags) == "Nature"


def test_shutterstock_video_zero_score_defaults_to_nature() -> None:
    assert map_to_shutterstock_category_video("zzz", "qqq", ["xxx"]) == "Nature"
