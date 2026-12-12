#!/usr/bin/env python3

import ctypes
import ctypes.util
import sys
import time


def main() -> int:
    if len(sys.argv) != 7:
        return 2

    target_title = sys.argv[1]
    target_pid = int(sys.argv[2])
    left = int(sys.argv[3])
    top = int(sys.argv[4])
    width = int(sys.argv[5])
    height = int(sys.argv[6])

    lib_name = ctypes.util.find_library("X11") or "libX11.so.6"
    x11 = ctypes.cdll.LoadLibrary(lib_name)

    class XWindowAttributes(ctypes.Structure):
        _fields_ = [
            ("x", ctypes.c_int),
            ("y", ctypes.c_int),
            ("width", ctypes.c_int),
            ("height", ctypes.c_int),
            ("border_width", ctypes.c_int),
            ("depth", ctypes.c_int),
            ("visual", ctypes.c_void_p),
            ("root", ctypes.c_ulong),
            ("class", ctypes.c_int),
            ("bit_gravity", ctypes.c_int),
            ("win_gravity", ctypes.c_int),
            ("backing_store", ctypes.c_int),
            ("backing_planes", ctypes.c_ulong),
            ("backing_pixel", ctypes.c_ulong),
            ("save_under", ctypes.c_int),
            ("colormap", ctypes.c_ulong),
            ("map_installed", ctypes.c_int),
            ("map_state", ctypes.c_int),
            ("all_event_masks", ctypes.c_long),
            ("your_event_mask", ctypes.c_long),
            ("do_not_propagate_mask", ctypes.c_long),
            ("override_redirect", ctypes.c_int),
            ("screen", ctypes.c_void_p),
        ]

    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XFetchName.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_char_p)]
    x11.XFetchName.restype = ctypes.c_int
    x11.XQueryTree.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.POINTER(ctypes.c_ulong)),
        ctypes.POINTER(ctypes.c_uint),
    ]
    x11.XQueryTree.restype = ctypes.c_int
    x11.XFree.argtypes = [ctypes.c_void_p]
    x11.XGetWindowAttributes.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(XWindowAttributes)]
    x11.XGetWindowAttributes.restype = ctypes.c_int
    x11.XMoveResizeWindow.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
        ctypes.c_uint,
    ]
    x11.XMapRaised.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x11.XInternAtom.restype = ctypes.c_ulong
    x11.XGetWindowProperty.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.c_ulong,
        ctypes.c_long,
        ctypes.c_long,
        ctypes.c_int,
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.POINTER(ctypes.c_ubyte)),
    ]
    x11.XGetWindowProperty.restype = ctypes.c_int

    display = x11.XOpenDisplay(None)
    if not display:
        return 1

    root = x11.XDefaultRootWindow(display)
    net_wm_pid = x11.XInternAtom(display, b"_NET_WM_PID", 0)
    xa_cardinal = 6

    def window_title(window_id: int) -> str:
        name = ctypes.c_char_p()
        if x11.XFetchName(display, window_id, ctypes.byref(name)) and name.value:
            try:
                return name.value.decode("utf-8", errors="ignore")
            finally:
                x11.XFree(name)
        return ""

    def window_pid(window_id: int) -> int | None:
        actual_type = ctypes.c_ulong()
        actual_format = ctypes.c_int()
        nitems = ctypes.c_ulong()
        bytes_after = ctypes.c_ulong()
        prop = ctypes.POINTER(ctypes.c_ubyte)()

        status = x11.XGetWindowProperty(
            display,
            window_id,
            net_wm_pid,
            0,
            1,
            0,
            xa_cardinal,
            ctypes.byref(actual_type),
            ctypes.byref(actual_format),
            ctypes.byref(nitems),
            ctypes.byref(bytes_after),
            ctypes.byref(prop),
        )
        if status != 0 or not prop:
            return None

        try:
            value = ctypes.cast(prop, ctypes.POINTER(ctypes.c_ulong))
            return int(value[0])
        finally:
            x11.XFree(prop)

    def find_window(window_id: int) -> int | None:
        title = window_title(window_id)
        pid = window_pid(window_id)
        if pid == target_pid or (title and target_title in title):
            return window_id

        root_return = ctypes.c_ulong()
        parent_return = ctypes.c_ulong()
        children = ctypes.POINTER(ctypes.c_ulong)()
        count = ctypes.c_uint()

        if not x11.XQueryTree(
            display,
            window_id,
            ctypes.byref(root_return),
            ctypes.byref(parent_return),
            ctypes.byref(children),
            ctypes.byref(count),
        ):
            return None

        try:
            for index in range(count.value):
                found = find_window(children[index])
                if found is not None:
                    return found
        finally:
            if children:
                x11.XFree(children)

        return None

    deadline = time.time() + 8.0
    while time.time() < deadline:
        window_id = find_window(root)
        if window_id is not None:
            x11.XMoveResizeWindow(display, window_id, left, top, width, height)
            x11.XMapRaised(display, window_id)
            x11.XFlush(display)
            x11.XCloseDisplay(display)
            return 0

        time.sleep(0.2)

    x11.XCloseDisplay(display)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
