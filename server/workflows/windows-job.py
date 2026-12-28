"""Run one argv in a Windows Job Object. Closing the job kills all descendants."""
import ctypes as c
from ctypes import wintypes as w
import os
import subprocess
import sys
import threading


class BasicLimits(c.Structure):
    _fields_ = [
        ("process_time", c.c_longlong), ("job_time", c.c_longlong),
        ("flags", w.DWORD), ("min_ws", c.c_size_t), ("max_ws", c.c_size_t),
        ("processes", w.DWORD), ("affinity", c.c_size_t),
        ("priority", w.DWORD), ("scheduling", w.DWORD),
    ]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io", c.c_ulonglong * 6),
        ("memory", c.c_size_t * 4),
    ]


kernel = c.WinDLL("kernel32", use_last_error=True)
kernel.CreateJobObjectW.restype = w.HANDLE
kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
job = kernel.CreateJobObjectW(None, None)
if not job:
    raise c.WinError(c.get_last_error())
limits = ExtendedLimits()
limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
if not kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)):
    raise c.WinError(c.get_last_error())
# Assign ourselves before spawning. Only this process holds the job handle.
if not kernel.AssignProcessToJobObject(job, w.HANDLE(-1)):
    raise c.WinError(c.get_last_error())


def watch_panel():
    if not os.read(0, 1):
        os._exit(1)


threading.Thread(target=watch_panel, daemon=True).start()
sys.exit(subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL, shell=False))
