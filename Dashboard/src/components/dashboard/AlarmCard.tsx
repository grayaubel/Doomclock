import { Lock, LockOpen, Smartphone } from "lucide-react";
import type { AlarmStatusData } from "../../types/clock";
import { ConnectionTag } from "../ConnectionTag";

export function AlarmCard({ alarm }: { alarm: AlarmStatusData }) {
  const hasClock = alarm.currentTime.includes(":") && !/^unknown$/i.test(alarm.currentTime);
  const [hours = "--", minutes = "--"] = hasClock ? alarm.currentTime.split(":") : ["--", "--"];
  const alarmTimeText =
    alarm.alarmTime && !/^unknown$/i.test(alarm.alarmTime.trim()) ? alarm.alarmTime : "N/A";
  const lockStatusText =
    alarm.lockStatus && !/^unknown$/i.test(alarm.lockStatus.trim()) ? alarm.lockStatus : "N/A";
  const isLocked = /^locked$/i.test(lockStatusText);
  const isUnlocked = /^unlocked$/i.test(lockStatusText);
  const phoneInsertedText =
    alarm.phoneInserted === null || alarm.phoneInserted === undefined
      ? "N/A"
      : alarm.phoneInserted
        ? "Yes"
        : "No";
  return (
    <article className="glass-card alarm-card">
      <div className="clock-display">
        <span>{hours}</span>
        <b>:</b>
        <span>{minutes}</span>
      </div>
      <dl className="alarm-details">
        <div>
          <dt>Alarm</dt>
          <dd>{alarmTimeText}</dd>
        </div>
        <div>
          <dt>Lock status</dt>
          <dd>
            {isLocked && <Lock size={16} strokeWidth={2} aria-hidden="true" />}
            {isUnlocked && <LockOpen size={16} strokeWidth={2} aria-hidden="true" />}
            <span>{lockStatusText}</span>
          </dd>
        </div>
        <div>
          <dt>Phone inserted</dt>
          <dd>
            <Smartphone size={16} strokeWidth={2} aria-hidden="true" />
            <span>{phoneInsertedText}</span>
          </dd>
        </div>
      </dl>
      <ConnectionTag connected={alarm.connected} label={alarm.connectionLabel} />
    </article>
  );
}
