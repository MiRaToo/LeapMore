package com.leapmore.app;

// One monotonic deadline for the native recorder. A view can shorten only
// normal polling, never a retry, a rate-limit cooldown or a pending write.
final class RecordingCadence {
    private String requested;
    private boolean visible;
    private long completed = -1;
    private int normalDelay;

    String view() { return visible ? requested : null; }

    void visible(boolean active) { visible = active; }

    void view(String id, boolean active) {
        if (active) requested = id;
        else if (id.equals(requested)) requested = null;
    }

    void clear() { requested = null; visible = false; }

    void started() { completed = -1; }

    void completed(long now, int delay) {
        completed = now;
        normalDelay = delay;
    }

    int interval(int adaptive) {
        return view() != null ? Math.min(6000, adaptive) : adaptive;
    }

    int remaining(long now) {
        if (completed < 0) return -1;
        return (int) Math.max(0, interval(normalDelay) - Math.max(0, now - completed));
    }
}
