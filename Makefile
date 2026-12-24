all: chicken altchicken

altchicken:	altchicken.c
	gcc -o altchicken altchicken.c `sdl2-config --cflags --libs`

chicken:	chicken.c
	gcc -o chicken chicken.c `sdl2-config --cflags --libs`
