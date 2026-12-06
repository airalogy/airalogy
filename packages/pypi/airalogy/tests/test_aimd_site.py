import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from airalogy.aimd_site import AimdSite, load_site
from airalogy.archive import pack_protocol_archive, pack_protocols_archive, validate_archive

REPO = Path(__file__).resolve().parents[4]
EXAMPLE = REPO / "examples/aimd-site"


@pytest.fixture
def site_dir(tmp_path):
    return Path(shutil.copytree(EXAMPLE, tmp_path / "docs"))


def test_schema_and_example_match_the_cli_contract():
    schema = json.loads((REPO / "schemas/aimd/site.v1.schema.json").read_text())
    assert schema.pop("$schema") == "https://json-schema.org/draft/2020-12/schema"
    assert schema == AimdSite.model_json_schema()
    site = load_site(EXAMPLE)
    assert site.locales[0] == "en"
    assert [(p.route, p.group) for p in site.navigation("zh")] == [
        ("/zh/", None), ("/zh/guide/", "指南"),
    ]
    assert load_site(EXAMPLE / "aimd-site.json") == site


def test_pages_can_be_exchanged_independently(tmp_path):
    pages = [EXAMPLE / locale / "guide" for locale in ("en", "zh")]
    single = pack_protocol_archive(pages[0], tmp_path / "single.aira")
    bundle = pack_protocols_archive(pages, tmp_path / "bundle.aira")
    for path in [single, bundle]:
        assert validate_archive(path) == (True, [])
        with zipfile.ZipFile(path) as archive:
            members = archive.namelist()
            assert not any("_site/" in name or "aimd-site.json" in name for name in members)
            manifest = json.loads(archive.read("_airalogy_archive/manifest.json"))
            if path == single:
                assert manifest["kind"] == "protocol"
                assert archive.read("files/page.svg") == (pages[0] / "files/page.svg").read_bytes()
            else:
                assert manifest["kind"] == "protocols"
                assert len(manifest["protocols"]) == 2
                for protocol, page in zip(manifest["protocols"], pages, strict=True):
                    assert archive.read(protocol["archive_root"] + "/files/page.svg") == (page / "files/page.svg").read_bytes()


@pytest.mark.parametrize("changes", [
    {"id": "en.welcome"}, {"route": "/en/"}, {"route": "/fr/guide/"}, {"route": "/en/../"},
    {"root": "_site/files"}, {"root": "../en/guide"}, {"root": "en"},
    {"file": "en/welcome.aimd"}, {"entrypoint": "wrong.md"},
])
def test_invalid_or_overlapping_pages(site_dir, changes):
    manifest = site_dir / "aimd-site.json"
    data = json.loads(manifest.read_text())
    data["pages"][1].update(changes)
    manifest.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        load_site(manifest)


@pytest.mark.parametrize("changes", [
    {"locales": ["en", "en", "zh"]}, {"locales": ["en", "fr", "zh"]},
    {"logo": "en/guide/files/page.svg"}, {"logo": "_site/files/missing.svg"},
    {"version": 2}, {"version": True},
])
def test_invalid_site(site_dir, changes):
    manifest = site_dir / "aimd-site.json"
    data = json.loads(manifest.read_text())
    data.update(changes)
    manifest.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        load_site(site_dir)


def test_missing_media_reports_location_and_cli_exit_status(site_dir):
    (site_dir / "zh/guide/protocol.aimd").write_text(
        '> ~~~media\n> src: "https://example.org/movie.mp4"\n> poster: files/absent.png\n> ~~~\n'
    )
    result = subprocess.run(
        [sys.executable, "-m", "airalogy.cli", "site", "validate", str(site_dir)],
        text=True, capture_output=True,
    )
    assert result.returncode == 1
    assert "zh/guide/protocol.aimd:1" in result.stderr
    assert "absent.png" in result.stderr


def test_quoted_examples_are_opaque_and_remote_images_need_no_network(site_dir):
    (site_dir / "en/welcome.aimd").write_text(
        '````aimd\n```fig\nsrc: files/absent.svg\n```\n````\n'
        '\n```fig\nsrc: https://example.invalid/photo.png\n```\n'
    )
    load_site(site_dir)


def test_flat_pages_cannot_borrow_another_pages_assets(site_dir):
    (site_dir / "en/welcome.aimd").write_text('```fig\nsrc: guide/files/page.svg\n```\n')
    with pytest.raises(ValueError, match="Local assets require a page directory"):
        load_site(site_dir)


def test_files_must_belong_to_the_declared_page(site_dir):
    image = site_dir / "zh/guide/files/page.svg"
    image.unlink()
    image.symlink_to(site_dir / "en/guide/files/page.svg")
    with pytest.raises(ValueError, match="symbolic link"):
        load_site(site_dir)
