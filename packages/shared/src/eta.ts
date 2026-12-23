import type { Coordinates } from './cities.js';

const EARTH_RADIUS_KM = 6371;
const ROAD_DISTANCE_FACTOR = 1.3;
const AVERAGE_CITY_SPEED_KMH = 25;
const MIN_TRAVEL_MINUTES = 5;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in kilometers between two lat/lng points.
 */
export function haversineKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(from.lat)) *
      Math.cos(toRadians(to.lat)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Travel time estimate in whole minutes:
 * max(5, ceil((haversineKm * 1.3) / 25 * 60))
 */
export function calculateTravelMinutes(from: Coordinates, to: Coordinates): number {
  const distanceKm = haversineKm(from, to);
  const roadKm = distanceKm * ROAD_DISTANCE_FACTOR;
  const minutes = Math.ceil((roadKm / AVERAGE_CITY_SPEED_KMH) * 60);
  return Math.max(MIN_TRAVEL_MINUTES, minutes);
}

/**
 * Single-dish ETA: dish prep_minutes + travel_minutes.
 */
export function calculateDishEtaMinutes(prepMinutes: number, travelMinutes: number): number {
  return prepMinutes + travelMinutes;
}

/**
 * Multi-item cart/order ETA: parallel kitchen prep bottlenecked by max(prep_minutes) + travel_minutes.
 */
export function calculateCartEtaMinutes(
  prepMinutesList: readonly number[],
  travelMinutes: number,
): number {
  if (prepMinutesList.length === 0) {
    return travelMinutes;
  }
  return Math.max(...prepMinutesList) + travelMinutes;
}
