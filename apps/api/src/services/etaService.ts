import {
  calculateCartEtaMinutes,
  calculateDishEtaMinutes,
  calculateTravelMinutes,
  type Coordinates,
  getDefaultCityCoords,
  normalizeCity,
  type SupportedCity,
} from '@twiggy/shared';

export function resolveDeliveryCoordinates(params: {
  lat?: number;
  lng?: number;
  addressCoords?: Coordinates;
  city?: string | null;
}): Coordinates {
  if (params.lat !== undefined && params.lng !== undefined) {
    return { lat: params.lat, lng: params.lng };
  }
  if (params.addressCoords) {
    return params.addressCoords;
  }
  const normalized: SupportedCity | null = params.city ? normalizeCity(params.city) : null;
  return getDefaultCityCoords(normalized ?? 'Bengaluru');
}

export function computeTravelMinutes(restaurantCoords: Coordinates, deliveryCoords: Coordinates): number {
  return calculateTravelMinutes(restaurantCoords, deliveryCoords);
}

export function computeDishEta(prepMinutes: number, travelMinutes: number): number {
  return calculateDishEtaMinutes(prepMinutes, travelMinutes);
}

export function computeCartEta(prepMinutesList: readonly number[], travelMinutes: number): number {
  return calculateCartEtaMinutes(prepMinutesList, travelMinutes);
}
