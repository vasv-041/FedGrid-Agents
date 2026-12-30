import heroImg from '../assets/images/hero_ev_charging_1798635922879.jpg';
import apartmentImg from '../assets/images/station_apartment_1798635922859.jpg';
import mallImg from '../assets/images/station_mall_1798635922379.jpg';
import officeImg from '../assets/images/station_office_1798635923504.jpg';
import highwayImg from '../assets/images/station_highway_1798635925141.jpg';

export const HERO_IMAGE = heroImg;

export const STATION_IMAGES = {
  apartment: apartmentImg,
  mall: mallImg,
  office: officeImg,
  public_hub: highwayImg,
};

export function getStationImage(category) {
  return STATION_IMAGES[category] || heroImg;
}

export function formatOperatingHours(openHour, closeHour) {
  if (openHour === 0 && closeHour === 24) return 'Open 24 hours';
  return `${String(openHour).padStart(2, '0')}:00–${String(closeHour).padStart(2, '0')}:00`;
}

export function getChargeSpeedLabel(maxKw) {
  if (maxKw >= 100) return 'Super fast';
  if (maxKw >= 50) return 'Fast DC';
  if (maxKw >= 22) return 'Standard AC';
  return 'Home speed';
}
