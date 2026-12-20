---
title: Saving and Loading std::vector in Binary Files
tags: [C++]
date: 2022-07-03 00:00:00
---

Storing `std::string`, `vector`, and `vector<vector>`

```c++
#include <iostream>
#include <fstream>
#include <string>
#include <vector>

#define _PI                      3.14159265358979               // PI
#define _HALF_PI                 1.57079632679490               // PI / 2
#define _QUARTER_PI              0.78539816339745               // PI / 4
#define _TWAIN_PI                6.28318530717958               // PI * 2
#define _E                       2.71828182845905               // e
#define _LOG2E                   1.44269504088896               // log2(e)
#define _LOG10E                  0.43429448190325               // log10(e)
#define _LN2                     0.69314718055995               // ln(2)
#define _LN10                    2.30258509299405               // ln(10)
#define _SQRT_2                  1.41421356237310               // sqrt(2)
#define _SQRT_1_2                0.70710678118655               // 1/sqrt(2)


int main() {
    // Test data
    std::string String = "Strings";
    std::vector<double> Vector1D(10, _PI);
    std::vector<std::vector<double>> Vector2D{
            {_HALF_PI,  _QUARTER_PI},
            {_TWAIN_PI, _E},
            {_LOG2E,    _LOG10E},
            {_LN2,      _LN10},
            {_SQRT_2,   _SQRT_1_2},
            {_LOG2E,    _LOG10E},
            {_LN2,      _LN10},
            {_SQRT_2,   _SQRT_1_2}
    };

    std::ofstream ofstream("test.bin", std::ios::out | std::ios::binary);

    // Write the length first in raw byte format. Since String.size() is a temporary value and cannot be passed by address, assign it to a new variable
    std::streamsize outStringSize = String.size();
    // Cast the typed pointer to <const char *> and write sizeof(type) bytes
    ofstream.write(reinterpret_cast<const char *>(&outStringSize), sizeof(std::streamsize));
    ofstream.write(String.c_str(), std::streamsize(outStringSize * sizeof(char)));

    // Write 1D vector
    std::streamsize outVector1DSize = Vector1D.size();
    // Rely on vector contiguous storage: &vector<T>[0] yields a pointer of type T*
    // Cast the typed pointer to <const char *> and pass <length * sizeof(T)>
    ofstream.write(reinterpret_cast<const char *>(&outVector1DSize), sizeof(std::streamsize));
    ofstream.write(reinterpret_cast<const char *>(&Vector1D[0]), Vector1D.size() * sizeof(double));

    // Write 2D vector
    // A 2D vector cannot be written directly in one call; iterate over its inner vectors
    std::streamsize outVector2DSize = Vector2D.size();
    ofstream.write(reinterpret_cast<const char *>(&outVector2DSize), sizeof(std::streamsize));
    for (auto &item: Vector2D) {
        std::streamsize size = item.size();
        ofstream.write(reinterpret_cast<const char *>(&size), sizeof(std::streamsize));
        ofstream.write(reinterpret_cast<const char *>(&item[0]), item.size() * sizeof(double));
    }

    ofstream.close();

    // Read the data back
    std::ifstream ifstream("test.bin", std::ios::in | std::ios::binary);

    // Read StringSize first
    std::streamsize inStringSize;
    ifstream.read(reinterpret_cast<char *>(&inStringSize), sizeof(std::streamsize));

    // Allocate a buffer for reading
    std::vector<char> temp(inStringSize);
    ifstream.read(reinterpret_cast<char *>(&temp[0]), std::streamsize(inStringSize * sizeof(char)));
    // Construct the string from the buffer
    std::string inString(temp.begin(), temp.end());

    // Read 1D vector
    std::streamsize inVector1DSize;
    ifstream.read(reinterpret_cast<char *>(&inVector1DSize), sizeof(std::streamsize));
    std::vector<double> inVector1D(inVector1DSize);
    ifstream.read(reinterpret_cast<char *>(&inVector1D[0]), std::streamsize(inVector1DSize * sizeof(double)));

    // Read 2D vector
    std::streamsize inVector2DSize;
    ifstream.read(reinterpret_cast<char *>(&inVector2DSize), sizeof(std::streamsize));

    // Declare the 2D vector
    std::vector<std::vector<double>> inVector2D;
    for (std::streamsize n = 0; n < inVector2DSize; ++n) {
        // Read inner vector size
        std::streamsize inVector2DInnerSize = 0;
        ifstream.read(reinterpret_cast<char *>(&inVector2DInnerSize), sizeof(std::streamsize));

        // resize vector
        inVector2D.resize(inVector2DSize, std::vector<double>(inVector2DInnerSize));

        // Read 2D vector row
        ifstream.read(reinterpret_cast<char *>(&inVector2D[n][0]), std::streamsize(inVector2DInnerSize * sizeof(double)));
    }

    ifstream.close();

    // Verify data
    if (String == inString)
        std::cout << "String OK" << std::endl;
    else
        std::cout << __LINE__ << " ERROR" << std::endl;

    if (Vector1D.size() == inVector1D.size())
        std::cout << "Vector1D Size OK, " << Vector1D.size() << " = " << inVector1D.size() << std::endl;
    else
        std::cout << __LINE__ << "ERROR" << std::endl;

    for (int i = 0; i < Vector1D.size(); ++i) {
        if (Vector1D[i] == inVector1D[i])
            std::cout << "Vector1D " << i << " OK, " << Vector1D[i] << " = " << inVector1D[i] << std::endl;
        else
            std::cout << __LINE__ << "ERROR" << std::endl;
    }

    for (int i = 0; i < Vector2D.size(); ++i) {
        for (int j = 0; j < Vector2D[0].size(); ++j) {
            if (Vector2D[i][j] == inVector2D[i][j])
                std::cout << "Vector2D " << i << j << " OK, " << Vector2D[i][j] << " = " << inVector2D[i][j] << std::endl;
            else
                std::cout << __LINE__ << "ERROR" << std::endl;
        }
    }
    return 0;
}
```

Output

```
String OK
Vector1D Size OK, 10 = 10
Vector1D 0 OK, 3.14159 = 3.14159
Vector1D 1 OK, 3.14159 = 3.14159
Vector1D 2 OK, 3.14159 = 3.14159
Vector1D 3 OK, 3.14159 = 3.14159
Vector1D 4 OK, 3.14159 = 3.14159
Vector1D 5 OK, 3.14159 = 3.14159
Vector1D 6 OK, 3.14159 = 3.14159
Vector1D 7 OK, 3.14159 = 3.14159
Vector1D 8 OK, 3.14159 = 3.14159
Vector1D 9 OK, 3.14159 = 3.14159
Vector2D 00 OK, 1.5708 = 1.5708
Vector2D 01 OK, 0.785398 = 0.785398
Vector2D 10 OK, 6.28319 = 6.28319
Vector2D 11 OK, 2.71828 = 2.71828
Vector2D 20 OK, 1.4427 = 1.4427
Vector2D 21 OK, 0.434294 = 0.434294
Vector2D 30 OK, 0.693147 = 0.693147
Vector2D 31 OK, 2.30259 = 2.30259
Vector2D 40 OK, 1.41421 = 1.41421
Vector2D 41 OK, 0.707107 = 0.707107
Vector2D 50 OK, 1.4427 = 1.4427
Vector2D 51 OK, 0.434294 = 0.434294
Vector2D 60 OK, 0.693147 = 0.693147
Vector2D 61 OK, 2.30259 = 2.30259
Vector2D 70 OK, 1.41421 = 1.41421
Vector2D 71 OK, 0.707107 = 0.707107

Process finished with exit code 0

```
