import json
import sys
import urllib.request

CUSTOM_FIELD = "booru_notes"
BATCH_SIZE = 100

FIND_IMAGES_QUERY = """
query BooruNotesFindImagesWithNotes {
  findImages(
    image_filter: {
      custom_fields: [{ field: "booru_notes", modifier: NOT_NULL }]
    }
    filter: { per_page: -1 }
  ) {
    images {
      id
    }
  }
}
"""

BULK_CLEAR_MUTATION = """
mutation BooruNotesClearAllData($ids: [ID!]!) {
  bulkImageUpdate(
    input: { ids: $ids, custom_fields: { remove: ["booru_notes"] } }
  ) {
    id
  }
}
"""


def build_graphql_url(server_connection):
    scheme = server_connection.get("Scheme", "http")
    host = server_connection.get("Host", "localhost")
    if host == "0.0.0.0":
        host = "localhost"
    port = server_connection.get("Port", 9999)
    return f"{scheme}://{host}:{port}/graphql"


def call_graphql(url, cookie, query, variables=None):
    payload = json.dumps({"query": query, "variables": variables or {}}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if cookie:
        headers["Cookie"] = f"session={cookie}"
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with urllib.request.urlopen(req) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    if body.get("errors"):
        raise RuntimeError("; ".join(str(e.get("message", e)) for e in body["errors"]))
    return body.get("data", {})


def clear_all_data(server_connection):
    url = build_graphql_url(server_connection)
    cookie_obj = server_connection.get("SessionCookie") or {}
    cookie = cookie_obj.get("Value", "")

    data = call_graphql(url, cookie, FIND_IMAGES_QUERY)
    images = (data.get("findImages") or {}).get("images") or []
    ids = [img["id"] for img in images if img.get("id") is not None]

    if not ids:
        return "No booru_notes data found."

    for i in range(0, len(ids), BATCH_SIZE):
        batch = ids[i : i + BATCH_SIZE]
        call_graphql(url, cookie, BULK_CLEAR_MUTATION, {"ids": batch})

    return f"Cleared {CUSTOM_FIELD} from {len(ids)} image(s)."


def main():
    raw_input = sys.stdin.read().strip()
    payload = json.loads(raw_input) if raw_input else {}
    server_connection = payload.get("server_connection") or {}
    try:
        message = clear_all_data(server_connection)
        print(json.dumps({"output": message}))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
