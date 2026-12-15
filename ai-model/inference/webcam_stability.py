"""Apply CoReach T22 confirmation and deduplication to webcam predictions."""

from collections import OrderedDict, deque


class WebcamSession:
    window_size = 5
    required_votes = 4
    cooldown_seconds = 1.2
    frame_gap_seconds = 2.0
    release_frames = 2

    def __init__(self, sequence_length, now, min_confidence):
        self.sequence = deque(maxlen=sequence_length)
        self.last_seen = now
        self.min_confidence = min_confidence
        self.votes = deque(maxlen=self.window_size)
        self.held_class = None
        self.last_recorded_at = {}
        self.missing_hand_frames = 0

    def prepare_frame(self, now):
        if now - self.last_seen >= self.frame_gap_seconds:
            self.sequence.clear()
            self.votes.clear()
            self.held_class = None
            self.missing_hand_frames = 0
        self.last_seen = now

    def update(self, prediction, now):
        self.last_seen = now
        status = prediction["status"]
        if status != "success":
            self.votes.clear()
            if status == "no_hand":
                self.missing_hand_frames += 1
                if self.missing_hand_frames >= self.release_frames:
                    self.sequence.clear()
                    self.held_class = None
            else:
                self.missing_hand_frames = 0
            return prediction

        self.missing_hand_frames = 0
        class_id = prediction["class_id"]
        qualified = prediction["confidence"] >= self.min_confidence
        self.votes.append(class_id if qualified else None)
        matching_votes = self.votes.count(class_id)
        confirmed = (
            qualified and len(self.votes) == self.window_size
            and matching_votes >= self.required_votes
        )

        last_recorded_at = self.last_recorded_at.get(class_id, float("-inf"))
        should_record = (
            confirmed and self.held_class != class_id
            and now - last_recorded_at >= self.cooldown_seconds
        )
        if should_record:
            self.last_recorded_at[class_id] = now
            self.held_class = class_id

        result = {
            **prediction,
            "stability": {
                "window_size": self.window_size,
                "matching_votes": matching_votes,
                "should_record": should_record,
            },
        }
        if not confirmed:
            result.update(status="uncertain", gesture="", class_id=-1, top_predictions=[])
        return result


class WebcamSessions:
    max_sessions = 128
    ttl_seconds = 120

    def __init__(self):
        self.sessions = OrderedDict()

    def prepare(self, key, length, confidence, now):
        while self.sessions and now - next(iter(self.sessions.values())).last_seen >= self.ttl_seconds:
            self.sessions.popitem(last=False)
        session = self.sessions.pop(key, None)
        if session is None:
            if len(self.sessions) >= self.max_sessions:
                self.sessions.popitem(last=False)
            session = WebcamSession(length, now, confidence)
        else:
            session.prepare_frame(now)
        self.sessions[key] = session
        return session

    def get(self, key):
        return self.sessions.get(key)

    def reset(self, key=None):
        if key is None:
            self.sessions.clear()
        else:
            self.sessions.pop(key, None)
