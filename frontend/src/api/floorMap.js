import apiRequest from "./client";

export async function getFloorMap(floorId) {
  return apiRequest(
    `/api/floors/${floorId}/map`
  );
}

export async function updateFloorMap(
  floorId,
  data
) {
  return apiRequest(
    `/api/floors/${floorId}/map`,
    {
      method: "PUT",
      body: JSON.stringify(data),
    }
  );
}