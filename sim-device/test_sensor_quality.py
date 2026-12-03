import unittest
from types import SimpleNamespace

from sensor_quality import fault_sensors, update_sensors


class SensorQualityTests(unittest.TestCase):
    def test_missing_values_keep_last_numeric_value_but_fault_until_recovery(self):
        sensor = SimpleNamespace(presentValue=22, reliability='noFaultDetected')
        command = SimpleNamespace(presentValue=15, reliability='noFaultDetected')
        objects = {'sensor': ({'writable': False}, sensor), 'command': ({'writable': True}, command)}
        previous = {'sensor': 22, 'command': 15}
        write = lambda obj, value: setattr(obj, 'presentValue', value)
        for invalid in (None, float('nan'), float('inf'), '22', True):
            self.assertEqual(update_sensors(objects, {'sensor': invalid}, previous, write), 0)
            self.assertEqual(sensor.presentValue, 22)
            self.assertEqual(sensor.reliability, 'communicationFailure')
            self.assertEqual(command.reliability, 'noFaultDetected')
        update_sensors(objects, {'sensor': 22}, previous, write)
        self.assertEqual(sensor.reliability, 'noFaultDetected')
        fault_sensors(objects)
        self.assertEqual(sensor.reliability, 'communicationFailure')
        self.assertEqual(command.reliability, 'noFaultDetected')


if __name__ == '__main__':
    unittest.main()
