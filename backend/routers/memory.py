"""What the settings tab "memory" shows: how much the AI chats can look up."""
from collections import Counter

from fastapi import APIRouter, Depends

from services.auth import get_current_user
from services.memory_items import KINDS, Shelf

router = APIRouter()


@router.get("/memory")
def read_memory(current_user: str = Depends(get_current_user)):
    counts = Counter(item.kind for item in Shelf(current_user).items())
    return {"counts": {kind: counts[kind] for kind in KINDS}}
