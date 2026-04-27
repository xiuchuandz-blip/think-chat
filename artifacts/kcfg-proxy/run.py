import os
import uvicorn
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

BASE_PATH = os.environ.get("BASE_PATH", "/kcfg-proxy/")
PORT = int(os.environ.get("PORT", 20364))

os.chdir(os.path.dirname(os.path.abspath(__file__)))

from main import app

class StripBasePath(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.scope["path"]
        if path.startswith(BASE_PATH.rstrip("/")):
            new_path = path[len(BASE_PATH.rstrip("/")):]
            if not new_path.startswith("/"):
                new_path = "/" + new_path
            request.scope["path"] = new_path
            request.scope["raw_path"] = new_path.encode()
        return await call_next(request)

app.add_middleware(StripBasePath)

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT)
