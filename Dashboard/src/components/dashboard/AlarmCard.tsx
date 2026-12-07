import type { AlarmStatusData } from "../../types/clock";
import { ConnectionTag } from "../ConnectionTag";
import { icons } from "../icons";

export function AlarmCard({ alarm }: { alarm: AlarmStatusData }) {
  const hasClock = alarm.currentTime.includes(":") && !/^unknown$/i.test(alarm.currentTime);
  const [hours = "--", minutes = "--"] = hasClock ? alarm.currentTime.split(":") : ["--", "--"];
  const alarmTimeText =
    alarm.alarmTime && !/^unknown$/i.test(alarm.alarmTime.trim()) ? alarm.alarmTime : "N/A";
  const lockStatusText =
    alarm.lockStatus && !/^unknown$/i.test(alarm.lockStatus.trim()) ? alarm.lockStatus : "N/A";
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
          <dt>Lock duration</dt>
          <dd>
            {alarm.lockDurationMinutes === null ? (
              <strong>N/A</strong>
            ) : (
              <>
                <strong>{alarm.lockDurationMinutes}</strong> Minutes
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Lock status</dt>
          <dd>
            <img src={icons.lock} alt="" /> {lockStatusText}
          </dd>
        </div>
      </dl>
      <ConnectionTag connected={alarm.connected} label={alarm.connectionLabel} />
    </article>
  );
}
