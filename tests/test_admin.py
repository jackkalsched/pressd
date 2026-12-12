import pytest
from fastapi import HTTPException

from backend import deps, main
from backend.models import PressUser


def test_admin_user_only_listed_ids(monkeypatch):
    monkeypatch.setattr(deps, "ADMIN_USER_IDS", {7})
    assert deps.admin_user(PressUser(id=7, name="a")).id == 7
    with pytest.raises(HTTPException) as e:
        deps.admin_user(PressUser(id=8, name="b"))
    assert e.value.status_code == 403


def test_maintenance_routes_are_admin_only():
    from backend.routers import util
    admin = {r.path for r in util.router.routes
             if any(d.dependency is deps.admin_user for d in r.dependencies)}
    assert "/util/backfill-genres" in admin and "/util/analyze-song" in admin
    assert not admin & {"/util/album-color", "/util/artist-image", "/util/backfill-covers"}


def test_render_refuses_to_start_without_jwt_secret(monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    monkeypatch.delenv("JWT_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        main.on_startup()


def test_open_aoty_and_create_user_routes_are_gone():
    routes = {(r.path, m) for r in main.app.routes for m in getattr(r, "methods", ())}
    assert not any(p.startswith("/aoty") for p, _ in routes)
    assert ("/users/", "POST") not in routes
