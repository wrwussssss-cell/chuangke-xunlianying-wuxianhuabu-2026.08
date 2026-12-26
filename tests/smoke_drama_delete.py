"""Isolated project-card/list deletion checks. No backend, user profile or real API calls."""
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


PROJECTS = "/api/drama/studio-projects"
STORE = "studio.drama.smoke."


def project(number, title):
    return {
        "id": f"00000000-0000-4000-8000-{number:012d}", "title": title, "rev": 3, "updated": number,
        "kind": "剧本", "source": "小安推门。", "ratio": "9:16", "style": "真人写实", "confirmed": True,
        "assets": [{"kind": "character", "id": "hero", "name": "小安", "prompt": "人物定妆"}],
        "episodes": [{"id": "ep1", "title": "开门", "segments": [{
            "id": "seg1", "title": "推门", "source": "小安推门。", "seconds": 10, "assets": ["hero"],
            "prompt": "小安右手推门。", "outputs": [
                {"id": "v1", "url": "/assets/output/test-1.mp4"},
                {"id": "v2", "url": "/assets/output/test-2.mp4"},
            ],
        }]}],
    }


def check(browser, root, layout):
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.set_default_timeout(5000)
    target, other = project(2, "清理测试"), project(1, "保留测试")
    pid = target["id"]
    errors, requests, confirmations = [], [], []
    deleted = False
    mode = "cancel"
    page.on("pageerror", lambda error: errors.append(str(error)))

    def serve(route):
        nonlocal deleted
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        if url.hostname != "drama.test":
            return route.abort()
        if path.startswith("/static/") and path.endswith((".js", ".css", ".html")):
            asset = (root / path[1:]).resolve()
            if asset.is_relative_to((root / "static").resolve()) and asset.is_file():
                return route.fulfill(path=asset)
            return route.abort()
        if path == "/api/auth/status":
            return route.fulfill(json={"authenticated": True, "username": "smoke"})
        if path == "/api/providers":
            return route.fulfill(json={"providers": []})
        if path == PROJECTS and request.method == "GET":
            rows = [{"id": p["id"], "rev": p["rev"], "state": p} for p in (target, other)]
            if deleted:
                rows[0] = {"id": pid, "rev": 3, "deleted": True, "purged": True, "state": None}
            return route.fulfill(json={"data": {"projects": rows}})
        if path.startswith(PROJECTS + "/"):
            requests.append((request.method, path, parse_qs(url.query), request.post_data_json))
            if request.method == "PUT":
                data = {"stateStored": True, "studioRevision": 3}
                if mode != "unsupported":
                    data["supportsPurge"] = True
                return route.fulfill(json={"data": data})
            if request.method == "DELETE":
                if mode == "conflict":
                    return route.fulfill(status=409, json={"error": {"message": "项目已在其他窗口更新"}})
                if mode == "incomplete":
                    return route.fulfill(json={"data": {}})
                if mode == "success" and path == PROJECTS + "/" + pid:
                    deleted = True
                    return route.fulfill(json={"data": {
                        "purged": True, "deletedVideos": 1, "deletedFiles": 4, "archivedImages": 2,
                        "keptImages": 1, "keptVideos": 1, "keptFiles": 1,
                    }})
            return route.fulfill(status=400, json={"detail": "意外请求"})
        return route.fulfill(json={"data": {}})

    def on_dialog(dialog):
        confirmations.append((dialog.type, dialog.message))
        if mode == "cancel":
            dialog.dismiss()
        else:
            dialog.accept()

    context.route("**/*", serve)
    page.on("dialog", on_dialog)
    page.goto("http://drama.test/static/drama-studio.html#script", wait_until="networkidle")
    page.click("#" + layout + "View")
    expect(page.locator("#projectCount")).to_have_text("2 个项目")
    expect(page.locator("#" + layout + "View")).to_have_attribute("aria-pressed", "true")
    assert page.locator("#projects").evaluate("el => el.classList.contains('is-list')") == (layout == "list")
    button = page.get_by_role("button", name="删除项目「清理测试」", exact=True)
    status = page.locator("#homeStatus")

    def cached():
        return page.evaluate("k=>JSON.parse(localStorage.getItem(k))", STORE + "project:" + pid)

    button.click()
    assert not requests and cached() == target
    assert confirmations[0][0] == "confirm"
    assert all(word in confirmations[0][1] for word in ("清理测试", "2 个视频版本", "素材库", "提示词", "无法恢复"))
    for mode, message in [("unsupported", "重启画布服务"), ("conflict", "项目已在其他窗口更新"),
                          ("incomplete", "未收到完整的清理结果"), ("success", "清理视频 1 个")]:
        requests.clear()
        button.click()
        expect(status).to_contain_text(message)
        expected = ["PUT"] if mode == "unsupported" else ["PUT", "DELETE"]
        assert [req[0] for req in requests] == expected
        assert all(req[1] == PROJECTS + "/" + pid for req in requests)
        assert requests[0][3]["studioState"] == target
        if mode != "unsupported":
            assert requests[1][2] == {"purge": ["true"], "expected": ["3"]}
            workspace = requests[1][3]["workspace"]
            assert any(f["path"] == "bible.json" for f in workspace)
            assert any("小安右手推门。" in f["content"] for f in workspace)
        if mode != "success":
            assert cached() == target and not deleted
            expect(button).to_be_visible()
            expect(page.locator("#projectCount")).to_have_text("2 个项目")

    assert deleted and cached() is None and len(confirmations) == 5
    assert page.evaluate("k=>localStorage.getItem(k)", STORE + "synced:" + pid) is None
    for fragment in ("清理交付文件 4 个", "素材库新增 2 张", "共享", "已保留"):
        expect(status).to_contain_text(fragment)
    expect(page.locator("#projectCount")).to_have_text("1 个项目")
    expect(button).to_have_count(0)
    # Simulate another tab with a stale, already-purged cache on reload.
    page.evaluate("([k, p])=>localStorage.setItem(k, JSON.stringify(p))", [STORE + "project:" + pid, target])
    requests.clear()
    page.reload(wait_until="networkidle")
    expect(page.locator("#projectCount")).to_have_text("1 个项目")
    expect(page.locator("#projects")).to_contain_text(other["title"])
    expect(button).to_have_count(0)
    assert cached() is None and not requests
    assert page.evaluate("k=>JSON.parse(localStorage.getItem(k))", STORE + "project:" + other["id"]) == other
    assert not errors, errors
    context.close()
    print(root.name, layout, "PASS")


if __name__ == "__main__":
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel="chrome", headless=True)
        for folder in sys.argv[1:] or [Path(__file__).resolve().parents[1]]:
            for layout in ("card", "list"):
                check(chrome, Path(folder), layout)
        chrome.close()
