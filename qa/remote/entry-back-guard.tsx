// The Remote page behind a router that behaves as Next's does where it matters: its popstate listener is added before the
// page's own, and it drops the page in that same event when the address is no longer the page's.
import "@/components/history-gate";
import "./toy-router";
import "./entry";
