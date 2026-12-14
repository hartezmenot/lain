#!/usr/bin/env python3
"""LAIN's Linux app window: a real GTK/WebKit window over the browser surface.

The browser surface server (src/browsersurface.js) remains the transport — the
same Harness page and the same /bridge — but on Linux the page is shown in a
native window instead of a browser tab. Nothing here talks to a provider or
holds a secret; it only displays the loopback URL it is given.

Usage:
  python3 linuxapp.py --check
  python3 linuxapp.py <url> [title]
"""

import sys


def check():
    # --check is deliberately silent about the display: the caller has already
    # established that one exists. It proves the typelib and the bindings load.
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2  # noqa: F401
    print("ok")
    return 0


def run(url, title="LAIN"):
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2, GLib

    window = Gtk.Window(title=title)
    window.set_default_size(1440, 900)
    window.set_position(Gtk.WindowPosition.CENTER)
    # A LAIN window is the application, not a browser: no URL bar, no tabs.
    window.set_wmclass("lain", "LAIN")

    view = WebKit2.WebView()
    settings = view.get_settings()
    try:
        settings.set_property("enable-developer-extras", False)
        settings.set_property("enable-javascript", True)
        settings.set_property("enable-webgl", True)
    except Exception:
        pass

    def on_close(_window):
        Gtk.main_quit()
        return False

    window.connect("destroy", on_close)
    window.add(view)
    window.show_all()
    view.load_uri(url)

    # A page can call window.close() (the shim's Exit LAIN). WebKit reports it
    # through web-view's close signal; the window then goes with it.
    try:
        view.connect("close", lambda _v: (Gtk.main_quit(), False)[1])
    except Exception:
        pass

    Gtk.main()
    return 0


def main(argv):
    if len(argv) > 1 and argv[1] == "--check":
        return check()
    if len(argv) < 2:
        sys.stderr.write("usage: linuxapp.py <url> [title]\n")
        return 2
    return run(argv[1], argv[2] if len(argv) > 2 else "LAIN")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
