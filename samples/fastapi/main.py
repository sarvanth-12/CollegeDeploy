from fastapi import FastAPI

app = FastAPI()


@app.get("/")
def home():
    return {"service": "CollegeDeploy FastAPI sample"}


@app.get("/health")
def health():
    return {"status": "UP"}
