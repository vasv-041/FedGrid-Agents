/**
 * Architectural miniature city block planner for FedGrid Agents.
 * Central EV Charging Plaza & Grid Substation sits at the center of a clean road loop.
 * Dataset site buildings occupy outer perimeter blocks with zero road/bay collisions.
 */

export const ROAD_WIDTH = 3.2;
export const LANE_OFFSET = 0.78;
export const CITY_EXTENT = 24.5;

// Outer perimeter road coordinates
export const ROADS = {
  southMainZ: 10.5, // Main entry/exit boulevard
  northCrossZ: -10.5,
  westAveX: -13.5,
  eastAveX: 13.5,
};

// 8 Designated Numbered EV Parking Bays & Adjacent Charging Pedestals
export const CHARGING_BAYS = [
  {
    bayId: 'BAY-01',
    bayNumber: '01',
    chargerId: 'CHG-01',
    row: 'north',
    x: -3.6,
    z: -3.4,
    yaw: Math.PI,
    pedestalX: -2.45,
    pedestalZ: -4.45,
    ratedKw: 150,
    connectorType: 'CCS2',
  },
  {
    bayId: 'BAY-02',
    bayNumber: '02',
    chargerId: 'CHG-02',
    row: 'north',
    x: -0.8,
    z: -3.4,
    yaw: Math.PI,
    pedestalX: 0.35,
    pedestalZ: -4.45,
    ratedKw: 150,
    connectorType: 'CCS2',
  },
  {
    bayId: 'BAY-03',
    bayNumber: '03',
    chargerId: 'CHG-03',
    row: 'north',
    x: 2.0,
    z: -3.4,
    yaw: Math.PI,
    pedestalX: 3.15,
    pedestalZ: -4.45,
    ratedKw: 50,
    connectorType: 'CCS2',
  },
  {
    bayId: 'BAY-04',
    bayNumber: '04',
    chargerId: 'CHG-04',
    row: 'north',
    x: 4.8,
    z: -3.4,
    yaw: Math.PI,
    pedestalX: 5.95,
    pedestalZ: -4.45,
    ratedKw: 50,
    connectorType: 'CCS2',
  },
  {
    bayId: 'BAY-05',
    bayNumber: '05',
    chargerId: 'CHG-05',
    row: 'south',
    x: -3.6,
    z: 3.4,
    yaw: 0,
    pedestalX: -2.45,
    pedestalZ: 4.45,
    ratedKw: 22,
    connectorType: 'Type2',
  },
  {
    bayId: 'BAY-06',
    bayNumber: '06',
    chargerId: 'CHG-06',
    row: 'south',
    x: -0.8,
    z: 3.4,
    yaw: 0,
    pedestalX: 0.35,
    pedestalZ: 4.45,
    ratedKw: 22,
    connectorType: 'Type2',
  },
  {
    bayId: 'BAY-07',
    bayNumber: '07',
    chargerId: 'CHG-07',
    row: 'south',
    x: 2.0,
    z: 3.4,
    yaw: 0,
    pedestalX: 3.15,
    pedestalZ: 4.45,
    ratedKw: 50,
    connectorType: 'CCS2',
  },
  {
    bayId: 'BAY-08',
    bayNumber: '08',
    chargerId: 'CHG-08',
    row: 'south',
    x: 4.8,
    z: 3.4,
    yaw: 0,
    pedestalX: 5.95,
    pedestalZ: 4.45,
    ratedKw: 22,
    connectorType: 'Type2',
  },
];

// Designated single-file waiting queue spots along west side of plaza
export const QUEUE_SLOTS = [
  { id: 'QUEUE-01', x: -7.0, z: -0.4, yaw: Math.PI },
  { id: 'QUEUE-02', x: -7.0, z: 2.4, yaw: Math.PI },
  { id: 'QUEUE-03', x: -7.0, z: 5.2, yaw: Math.PI },
];

export const SUBSTATION_POS = { x: 8.6, z: -2.2 };

export function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const DISTRICTS = {
  apartment: 'Residential Block',
  office: 'Commercial Office',
  industrial: 'Industrial site',
  mall: 'Retail Center',
  charging_station: 'Fleet & Energy Hub',
};

// Keep the central EV route intact. Extend the two through streets as sites are added.
export function buildCityParcels(nodes = []) {
  const ordered = [...nodes].sort((a, b) => {
    // Coordinates guide the order along the street. Parcels get their own safe spacing.
    return (a.coords?.z ?? 0) - (b.coords?.z ?? 0)
      || (a.coords?.x ?? 0) - (b.coords?.x ?? 0)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  const columns = Math.ceil(ordered.length / 2);
  return ordered.map((node, index) => {
    const north = index < columns;
    const rowSize = north ? columns : ordered.length - columns;
    const column = north ? index : index - columns;
    const roadZ = north ? ROADS.northCrossZ : ROADS.southMainZ;
    return {
      ...node,
      parcel: {
        x: (column - (rowSize - 1) / 2) * 8,
        z: roadZ + (north ? -6.5 : 6.5),
        roadZ,
        rotY: north ? 0 : Math.PI,
        spatialSource: node.coords ? 'coordinate_ordered_parcel' : 'synthetic_deterministic',
        seed: hashString(`${node.id}:${node.node_type}`),
        districtLabel: DISTRICTS[node.node_type] || 'Energy site',
      },
    };
  });
}

export function cityHalfWidth(nodes) {
  return nodes.reduce((width, { parcel }) => Math.max(width, Math.abs(parcel.x) + 5), CITY_EXTENT);
}

// Clean sidewalk loops strictly outside road carriageways
export const PEDESTRIAN_LOOPS = [
  [
    [-10.6, -7.8],
    [10.6, -7.8],
    [10.6, -6.9],
    [-10.6, -6.9],
  ],
  [
    [-10.6, 12.8],
    [10.6, 12.8],
    [10.6, 13.4],
    [-10.6, 13.4],
  ],
  [
    [-16.2, -8.2],
    [-15.6, -8.2],
    [-15.6, 8.2],
    [-16.2, 8.2],
  ],
  [
    [15.6, -8.2],
    [16.2, -8.2],
    [16.2, 8.2],
    [15.6, 8.2],
  ],
];
