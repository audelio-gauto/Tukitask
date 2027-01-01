export function cropRectangle(width: number, height: number, aspect: number, zoom: number, x: number, y: number) {
  const cropWidth = Math.min(width, height * aspect) / zoom;
  const cropHeight = cropWidth / aspect;
  return {
    x: (width - cropWidth) * x / 100,
    y: (height - cropHeight) * y / 100,
    width: cropWidth,
    height: cropHeight,
  };
}
