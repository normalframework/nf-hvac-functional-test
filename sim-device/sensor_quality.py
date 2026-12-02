"""Publish only finite sensor samples; BACnet retains a last value with an explicit fault."""
import math


def update_sensors(objects, next_values, previous_values, write_sensor):
    changed = 0
    for source_id, (point, obj) in objects.items():
        if point['writable']:
            continue
        value = next_values.get(source_id)
        if type(value) not in (int, float) or not math.isfinite(value):
            obj.reliability = 'communicationFailure'
            continue
        if abs(float(value) - previous_values[source_id]) >= 0.01:
            write_sensor(obj, value)
            changed += 1
        obj.reliability = 'noFaultDetected'
    return changed


def fault_sensors(objects):
    for point, obj in objects.values():
        if not point['writable']:
            obj.reliability = 'communicationFailure'
