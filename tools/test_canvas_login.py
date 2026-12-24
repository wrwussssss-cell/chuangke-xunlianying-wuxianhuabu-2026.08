"""在被测画布目录运行。登录数据仅写入一次性目录。"""
import asyncio
import os
from pathlib import Path
import sys
import tempfile

import httpx


async def verify_login():
    import main

    assert Path(main.DATA_DIR).resolve().is_relative_to(Path(os.environ["INFINITE_CANVAS_RUNTIME_DIR"]).resolve())
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost") as client:
        async def status():
            result = await client.get("/api/auth/status")
            assert result.status_code == 200
            assert result.json()["password_only"] is True
            return result.json()

        async def submit(route, expected, **fields):
            result = await client.post("/api/auth/" + route, json=fields)
            assert result.status_code == expected, (route, expected, result.status_code)
            if expected >= 400:
                assert main.AUTH_COOKIE not in result.cookies

        page = (await client.get("/")).text
        assert 'id="password"' in page and 'id="confirmPassword"' in page
        assert all(word not in page.lower() for word in ("username", "注册账号", "用户名", "registertab"))
        assert not (await status())["has_users"]
        await submit("register", 400, password="one", confirm_password="two")
        await submit("register", 200, password="字", confirm_password="字")
        assert (await status())["authenticated"]
        await submit("logout", 200)
        await submit("register", 409, username="extra", password="new", confirm_password="new")
        await submit("login", 401, password="wrong")
        await submit("login", 200, password="字")
        assert (await status())["username"] == main.AUTH_LOCAL_USERNAME
        await submit("logout", 200)

        def legacy_record(secret):
            salt, digest = main.password_hash(secret)
            return {"salt": salt, "password_hash": digest}

        records = {"legacy-a": legacy_record("first")}
        main.save_auth_users(records)
        await submit("login", 200, password="first")
        assert (await status())["username"] == "legacy-a"
        await submit("logout", 200)
        records["legacy-b"] = legacy_record("second")
        main.save_auth_users(records)
        await submit("login", 200, password="second")
        assert (await status())["username"] == "legacy-b"
        await submit("logout", 200)
        records["legacy-c"] = legacy_record("second")
        main.save_auth_users(records)
        await submit("login", 409, password="second")
        assert not (await status())["authenticated"]
        assert main.load_auth_users(strict=True) == records

        store = Path(main._auth_file_paths()[0])
        store.write_text("{", encoding="utf-8")
        assert (await client.get("/api/auth/status")).status_code == 503
        await submit("register", 503, password="new", confirm_password="new")
        assert store.read_text(encoding="utf-8") == "{"
        print("PASS password-only UI, setup, logout, login, legacy records, conflict, corrupt data")


if __name__ == "__main__":
    sys.path.insert(0, str(Path.cwd()))
    with tempfile.TemporaryDirectory() as runtime:
        os.environ["INFINITE_CANVAS_RUNTIME_DIR"] = runtime
        asyncio.run(verify_login())
