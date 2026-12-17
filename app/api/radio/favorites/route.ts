import { NextResponse } from "next/server";
import { isRadioStation, readRadioFavorites, updateRadioFavorites } from "@/lib/radio-favorites";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ favorites: readRadioFavorites() });
  } catch {
    return NextResponse.json({ error: "无法读取电台收藏" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!isRadioStation(body.station) || typeof body.pinned !== "boolean") {
      return NextResponse.json({ error: "Invalid station" }, { status: 400 });
    }
    return NextResponse.json({ favorites: updateRadioFavorites(body.station, body.pinned) });
  } catch {
    return NextResponse.json({ error: "无法保存电台收藏，请重试" }, { status: 500 });
  }
}
