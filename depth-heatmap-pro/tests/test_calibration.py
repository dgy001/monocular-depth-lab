import tempfile
import unittest
from pathlib import Path

import numpy as np

from depth_heatmap_app.calibration import (
    CalibrationPoint,
    TwoPointCalibration,
    center_roi,
    median_depth_around,
    near_fraction_in_roi,
    percentile_depth_in_roi,
)


class CalibrationTests(unittest.TestCase):
    def test_two_point_calibration_fits_exact_points(self):
        first = CalibrationPoint(pixel=(10, 10), raw_depth_m=1.5, actual_depth_m=2.0)
        second = CalibrationPoint(pixel=(20, 20), raw_depth_m=4.0, actual_depth_m=5.0)

        calibration = TwoPointCalibration.fit(first, second)

        self.assertAlmostEqual(calibration.apply(1.5), 2.0)
        self.assertAlmostEqual(calibration.apply(4.0), 5.0)
        self.assertTrue(calibration.enabled)

    def test_two_point_calibration_rejects_same_raw_depth(self):
        point = CalibrationPoint(pixel=(10, 10), raw_depth_m=2.0, actual_depth_m=2.0)

        with self.assertRaises(ValueError):
            TwoPointCalibration.fit(point, point)

    def test_calibration_round_trip(self):
        first = CalibrationPoint(pixel=(10, 10), raw_depth_m=1.5, actual_depth_m=2.0)
        second = CalibrationPoint(pixel=(20, 20), raw_depth_m=4.0, actual_depth_m=5.0)
        calibration = TwoPointCalibration.fit(first, second)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "calibration.json"
            calibration.save(path)
            loaded = TwoPointCalibration.load(path)

        self.assertAlmostEqual(loaded.scale, calibration.scale)
        self.assertAlmostEqual(loaded.bias, calibration.bias)
        self.assertEqual(loaded.points[0].pixel, first.pixel)


class DepthSelectionTests(unittest.TestCase):
    def test_center_roi_uses_requested_fraction(self):
        self.assertEqual(center_roi((100, 200), 0.75), (25, 12, 175, 87))

    def test_median_depth_around_ignores_invalid_values(self):
        depth = np.array(
            [
                [0.0, np.nan, 3.0],
                [1.0, 2.0, 100.0],
                [4.0, 5.0, 6.0],
            ],
            dtype=np.float32,
        )

        self.assertAlmostEqual(median_depth_around(depth, (1, 1), radius_px=1), 4.0)

    def test_percentile_depth_in_roi(self):
        depth = np.arange(1, 101, dtype=np.float32).reshape(10, 10)

        value = percentile_depth_in_roi(depth, (0, 0, 10, 10), percentile=10)

        self.assertAlmostEqual(value, 10.9, places=5)

    def test_near_fraction_in_roi(self):
        depth = np.array([[1.0, 2.0], [3.0, 4.0]], dtype=np.float32)

        value = near_fraction_in_roi(depth, (0, 0, 2, 2), threshold_m=2.0)

        self.assertAlmostEqual(value, 0.5)


if __name__ == "__main__":
    unittest.main()
