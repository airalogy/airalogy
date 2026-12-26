"""Version 1 of the AIMD documentation-site manifest."""

import re
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

import yaml
from markdown_it import MarkdownIt
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Text = Annotated[str, StringConstraints(min_length=1, strip_whitespace=True)]
Locale = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z][a-zA-Z0-9]*(?:-[a-zA-Z0-9]+)*$")]
PageId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")]


class SiteModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Page(SiteModel):
    id: PageId
    route: Annotated[str, StringConstraints(pattern=r"^/(?:[\w.-]+/)+$")]
    title: Text
    group: Text | None = None


class FilePage(Page):
    file: str


class DirectoryPage(Page):
    root: str
    entrypoint: Literal["protocol.aimd"] = "protocol.aimd"


def relative_path(value: str) -> Path:
    parts = value.split("/")
    if any(p in {"", ".", ".."} or not re.fullmatch(r"[\w.-]+", p) for p in parts):
        raise ValueError(f"Expected a portable relative path: {value!r}")
    return Path(*parts)


class AimdSite(SiteModel):
    format: Literal["airalogy.aimd.site"]
    version: Literal[1]
    title: Text
    locales: list[Locale] = Field(min_length=1)
    pages: list[DirectoryPage | FilePage] = Field(min_length=1)
    logo: str | None = None

    @field_validator("version", mode="before")
    @classmethod
    def version_is_numeric(cls, value):
        if isinstance(value, bool):
            raise ValueError("Expected site manifest version 1")
        return value

    def navigation(self, locale: str) -> list[Page]:
        """Return this locale's ordered pages. The first is its home page."""
        if locale not in self.locales:
            raise KeyError(locale)
        return [page for page in self.pages if page.route.split("/")[1] == locale]

    @model_validator(mode="after")
    def validate_structure(self):
        if len(set(self.locales)) != len(self.locales):
            raise ValueError("Duplicate locale")
        if self.logo is not None:
            logo = relative_path(self.logo)
            if not logo.is_relative_to("_site/files") or len(logo.parts) < 3:
                raise ValueError("The site logo must be a file under _site/files/")

        ids: set[str] = set()
        routes: set[str] = set()
        sources: set[Path] = set()
        roots: set[Path] = set()
        used_locales: set[str] = set()
        for page in self.pages:
            route = relative_path(page.route[1:-1])
            locale = route.parts[0]
            if locale not in self.locales:
                raise ValueError(f"Page {page.id}: unknown route locale {locale!r}")
            used_locales.add(locale)
            if page.id in ids or page.route in routes:
                raise ValueError(f"Duplicate page ID or route: {page.id}, {page.route}")
            ids.add(page.id)
            routes.add(page.route)

            if isinstance(page, DirectoryPage):
                root = relative_path(page.root.removesuffix("/"))
                roots.add(root)
                source = root / page.entrypoint
            else:
                source = relative_path(page.file)
            if source.parts[0] in {"_site", "_airalogy_archive"} or source.suffix != ".aimd":
                raise ValueError(f"Page {page.id}: invalid AIMD source {source}")
            if source in sources:
                raise ValueError(f"Multiple pages use {source}")
            sources.add(source)
        if set(self.locales) != used_locales:
            raise ValueError("Each declared locale must have an entry page")
        for source in sources:
            for parent in source.parents:
                if parent in roots and source != parent / "protocol.aimd":
                    raise ValueError(f"Page {source} is inside another page's Protocol root {parent}")
        return self


def _file(base: Path, relative: Path) -> Path:
    path = base / relative
    if path.resolve() != path or not path.is_file():
        raise ValueError(f"Missing file or symbolic link: {path}")
    return path


def _check_page_assets(source: Path, page: Page, markdown: MarkdownIt) -> None:
    for token in markdown.parse(source.read_text(encoding="utf-8")):
        if token.type != "fence":
            continue
        info = token.info.split(maxsplit=1)
        if not info or info[0].lower() not in {"fig", "media"}:
            continue
        kind = info[0].lower()
        line = token.map[0] + 1
        try:
            data = yaml.safe_load(token.content)
            if not isinstance(data, dict) or not isinstance(data.get("src"), str):
                raise ValueError(f"{kind} requires a string src")
            for key in (("src", "poster") if kind == "media" else ("src",)):
                if key not in data:
                    continue
                src = data[key]
                if not isinstance(src, str):
                    raise ValueError(f"{key} must be a string")
                url = urlsplit(src)
                if url.scheme in {"http", "https"} and url.hostname:
                    continue
                local = relative_path(src)
                if not isinstance(page, DirectoryPage) or len(local.parts) < 2 or local.parts[0] != "files":
                    raise ValueError(f"Local assets require a page directory and a files/ path: {src!r}")
                _file(source.parent, local)
        except (ValueError, yaml.YAMLError) as error:
            raise ValueError(f"{source}:{line}: {error}") from error


def load_site(path: Path) -> AimdSite:
    """Load a site directory or its JSON manifest and check its referenced files locally."""
    manifest = path / "aimd-site.json" if path.is_dir() else path
    base = manifest.parent.resolve()
    site = AimdSite.model_validate_json(_file(base, Path(manifest.name)).read_bytes())
    if site.logo is not None:
        _file(base, relative_path(site.logo))
    markdown = MarkdownIt("commonmark")
    for page in site.pages:
        relative = Path(page.root) / page.entrypoint if isinstance(page, DirectoryPage) else Path(page.file)
        _check_page_assets(_file(base, relative), page, markdown)
    return site
