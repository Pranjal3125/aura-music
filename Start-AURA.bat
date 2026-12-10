@echo off
title AURA — AI Music Vibe Director
cd /d "%~dp0"
echo Starting AURA AI Music Vibe Director...
call npm.cmd run dev -- --open
pause
