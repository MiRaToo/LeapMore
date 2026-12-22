package com.leapmore.app;

public final class RecordingCadenceTest {
    private static void expect(RecordingCadence clock, long now, int expected) {
        int wait = clock.remaining(now);
        if (wait != expected) throw new AssertionError("at " + now + " expected " + expected + " got " + wait);
    }

    public static void main(String[] args) {
        RecordingCadence clock = new RecordingCadence();
        clock.completed(1000, 60000);
        clock.view("old", true);
        expect(clock, 6000, 55000); // UI has not resumed
        clock.visible(true);
        expect(clock, 6000, 1000);
        clock.view("new", true);
        clock.view("old", false);
        expect(clock, 6500, 500); // late exit from a previous session
        clock.visible(false);
        expect(clock, 6900, 54100);
        clock.visible(true);
        expect(clock, 15000, 0); // overdue after a long pause
        clock.started();
        clock.view("new", false);
        clock.visible(false);
        clock.visible(true);
        expect(clock, 16000, -1); // network, storage and retry paths own the timer
        clock.completed(20000, 6000);
        clock.clear();
        expect(clock, 22000, 4000); // driving and short stops stay fast
        clock.completed(26000, 60000);
        clock.visible(true);
        expect(clock, 27000, 59000); // no stale view after a task change
        System.out.println("PASS Android recorder deadlines and hand-off");
    }
}
